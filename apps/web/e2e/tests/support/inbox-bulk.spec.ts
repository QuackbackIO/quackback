/**
 * Support inbox bulk actions (journeys INB-71..INB-76).
 *
 * Selection is keyboard-first: open a row, press `x` to add it to the
 * selection. Every test lists only its own rows (`?q=<marker>`) and selects
 * only those, so a bulk action can never touch another test's conversation.
 */
import type { Page } from '@playwright/test'
import {
  test,
  expect,
  conversationState,
  conversationTypeId,
  conversationWithMessage,
  openConversation,
  widgetStartConversation,
  inboxUrl,
  listRows,
  messagesOf,
  seedMacro,
  seedTag,
  type SeededConversation,
} from '../../support/inbox'
import { placeConv, restrictAssignee } from '../../support/access'
import { clientIp } from '../../support/api-client'
import { waitForServerFn } from '../../support/server-fns'
import { supportDb } from '../../support/db'
import { createTicket, pairedCustomerTicket, ticketApi, ticketRow } from '../../support/tickets'
import { toUuid } from '@quackback/ids'

test.use({ viewport: { width: 1920, height: 1080 } })

function bulkBar(page: Page) {
  return page.getByRole('toolbar', { name: 'Bulk actions' })
}

/** Open each row and press `x`: the bulk bar counts the selection. */
async function selectRows(page: Page, rows: SeededConversation[]) {
  // A live list update right after an earlier bulk action can reset the
  // selection mid-way; start over until the whole set sticks.
  await expect(async () => {
    const clear = bulkBar(page).getByRole('button', { name: 'Clear selection' })
    if (await clear.isVisible()) await clear.click()
    for (const [i, c] of rows.entries()) {
      const row = listRows(page, c.visitorName)
      await row.getByRole('button').first().click()
      await expect(page).toHaveURL(new RegExp(`i=${c.id}`), { timeout: 3_000 })
      await page.getByRole('heading', { level: 2 }).first().click()
      await page.keyboard.press('x')
      await expect(bulkBar(page).getByText(`${i + 1} selected`)).toBeVisible({ timeout: 3_000 })
    }
  }).toPass({ timeout: 30_000 })
}

/** Like selectRows, for any item kind: open it by its row text and press `x`. */
async function selectItems(page: Page, items: { id: string; text: string }[]) {
  await expect(async () => {
    const clear = bulkBar(page).getByRole('button', { name: 'Clear selection' })
    if (await clear.isVisible()) await clear.click()
    for (const [i, item] of items.entries()) {
      await listRows(page, item.text).getByRole('button').first().click()
      await expect(page).toHaveURL(new RegExp(`i=${item.id}`), { timeout: 3_000 })
      await page.getByRole('heading', { level: 2 }).first().click()
      await page.keyboard.press('x')
      await expect(bulkBar(page).getByText(`${i + 1} selected`)).toBeVisible({ timeout: 3_000 })
    }
  }).toPass({ timeout: 30_000 })
}

async function assignmentMacro(marker: string, principalId: string) {
  const answer = `Checking your order ${marker}`
  const macro = await seedMacro(`Review ${marker}`, answer, [
    { type: 'set_priority', priority: 'urgent' },
    { type: 'assign_agent', principalId },
  ])
  await restrictAssignee(principalId, 'blocked')
  return { name: macro.name, answer, id: macro.id }
}

async function runMacro(page: Page, name: string, sent: string[], unsent: string[] = []) {
  await bulkBar(page).getByRole('button', { name: 'Macro' }).press('Enter')
  const item = page.getByRole('menuitem', { name })
  await expect(item).toBeVisible()
  const response = waitForServerFn(page, 'bulkUpdateConversationsFn')
  await item.click()
  expect((await response).data).toEqual({
    succeeded: [],
    failed: [
      ...sent.map((id) => ({
        id,
        reason: 'Reply sent, some macro actions were not confirmed',
        replySent: true,
      })),
      ...unsent.map((id) => ({ id, reason: 'Conversation not found' })),
    ],
  })
}

async function expectOneReply(visitor: Page, uuid: string, answer: string, sender: string) {
  await expect(visitor.getByText(answer, { exact: true })).toBeVisible({ timeout: 15_000 })
  expect((await messagesOf(uuid)).filter((m) => m.sender_type === 'agent')).toMatchObject([
    { content: answer, is_internal: false, principal_id: sender },
  ])
  expect(await conversationState(uuid)).toMatchObject({
    priority: 'urgent',
    assigned_agent_principal_id: sender,
  })
}

test.describe('inbox bulk actions', () => {
  test(
    'INB-71 selecting rows shows the bulk bar with the right count; clearing hides it',
    {
      tag: '@core',
    },
    async ({ teammate, seed, marker }) => {
      const { page } = await teammate()
      const rows = [
        await seed({ visitorName: `Bulk one ${marker}` }),
        await seed({ visitorName: `Bulk two ${marker}` }),
        await seed({ visitorName: `Bulk three ${marker}` }),
      ]
      await page.goto(inboxUrl({ q: marker }))
      await expect(listRows(page, marker)).toHaveCount(3, { timeout: 15_000 })
      await expect(bulkBar(page)).toHaveCount(0)

      await selectRows(page, rows)
      await expect(bulkBar(page).getByText('3 selected')).toBeVisible()
      // `x` on a selected row takes it out again.
      await page.keyboard.press('x')
      await expect(bulkBar(page).getByText('2 selected')).toBeVisible()
      await bulkBar(page).getByRole('button', { name: 'Clear selection' }).click()
      await expect(bulkBar(page)).toHaveCount(0)
    }
  )

  test(
    'INB-72 bulk tag, assign and close apply to each selected row with a success toast',
    {
      tag: '@core',
    },
    async ({ teammate, seed, marker }) => {
      const { page, mate } = await teammate()
      const tag = await seedTag(`Bulk label ${marker}`)
      const rows = [
        await seed({ visitorName: `Bulk one ${marker}` }),
        await seed({ visitorName: `Bulk two ${marker}` }),
        await seed({ visitorName: `Bulk three ${marker}` }),
      ]
      const untouched = await seed({ visitorName: `Left alone ${marker}` })
      await page.goto(inboxUrl({ q: marker }))
      await expect(listRows(page, marker)).toHaveCount(4, { timeout: 15_000 })
      await selectRows(page, rows)

      const bar = bulkBar(page)
      await bar.getByRole('button', { name: 'Tag' }).click()
      await page.getByRole('menuitem', { name: tag.name }).click()
      await expect(page.getByText('Tagged 3 items')).toBeVisible({ timeout: 15_000 })

      // Each bulk action clears the selection; select again for the next.
      await expect(bar).toHaveCount(0)
      await selectRows(page, rows)
      await bar.getByRole('button', { name: 'Assign' }).click()
      await page.getByRole('menuitem', { name: 'Assign to me' }).click()
      await expect(page.getByText('Assigned 3 items')).toBeVisible({ timeout: 15_000 })

      await expect(bar).toHaveCount(0)
      await selectRows(page, rows)
      await bar.getByRole('button', { name: 'Close', exact: true }).click()
      await expect(page.getByText('Closed 3 items')).toBeVisible({ timeout: 15_000 })

      const sql = supportDb()
      for (const c of rows) {
        const state = await conversationState(c.uuid)
        expect(state.status).toBe('closed')
        expect(state.assigned_agent_principal_id).toBe(mate.principalUuid)
        const [tagged] = await sql`SELECT 1 FROM conversation_tag_assignments
        WHERE conversation_id = ${c.uuid} AND conversation_tag_id = ${tag.uuid}`
        expect(tagged).toBeTruthy()
      }
      const other = await conversationState(untouched.uuid)
      expect(other.status).toBe('open')
      expect(other.assigned_agent_principal_id).toBeNull()
      await expect(listRows(page, marker)).toHaveCount(1)
      await expect(listRows(page, untouched.visitorName)).toHaveCount(1)
    }
  )

  test(
    'INB-73 a bulk action where a row fails reports the partial success',
    {
      tag: '@nightly',
    },
    async ({ teammate, seed, marker }) => {
      const { page } = await teammate()
      const rows = [
        await seed({ visitorName: `Bulk one ${marker}` }),
        await seed({ visitorName: `Bulk two ${marker}` }),
      ]
      await page.goto(inboxUrl({ q: marker }))
      await expect(listRows(page, marker)).toHaveCount(2, { timeout: 15_000 })
      await selectRows(page, rows)
      // One selected conversation disappears before the action runs.
      await supportDb()`DELETE FROM conversations WHERE id = ${rows[1].uuid}`
      await bulkBar(page).getByRole('button', { name: 'Close', exact: true }).click()
      await expect(page.getByText('1 updated, 1 failed')).toBeVisible({ timeout: 15_000 })
      expect((await conversationState(rows[0].uuid)).status).toBe('closed')
    }
  )

  test(
    'INB-76 a bulk macro reply sends the macro text to each selected conversation',
    {
      tag: '@nightly',
    },
    async ({ teammate, seed, marker }) => {
      const { page } = await teammate()
      const macro = await seedMacro(`Bulk macro ${marker}`, `Thanks for writing in ${marker}`)
      const rows = [
        await seed({ visitorName: `Macro one ${marker}` }),
        await seed({ visitorName: `Macro two ${marker}` }),
      ]
      const untouched = await seed({ visitorName: `Macro none ${marker}` })
      await page.goto(inboxUrl({ q: marker }))
      await expect(listRows(page, marker)).toHaveCount(3, { timeout: 15_000 })
      await selectRows(page, rows)
      await bulkBar(page).getByRole('button', { name: 'Macro' }).click()
      await page.getByRole('menuitem', { name: macro.name }).click()
      for (const c of rows) {
        await expect
          .poll(async () =>
            (await messagesOf(c.uuid)).some(
              (m) =>
                m.sender_type === 'agent' && m.content.includes(`Thanks for writing in ${marker}`)
            )
          )
          .toBe(true)
      }
      expect((await messagesOf(untouched.uuid)).some((m) => m.sender_type === 'agent')).toBe(false)
    }
  )

  test(
    'INB-76 retrying a macro after a failed assignment sends only the outstanding reply',
    { tag: '@core' },
    async ({ browser, teammate, newTeammate, marker, people }) => {
      test.setTimeout(90_000)
      const { page, mate } = await teammate({ role: 'e2e_scoped_agent' })
      const target = await newTeammate({ roleKey: 'support_lead' })
      const { name, answer, id } = await assignmentMacro(marker, target.principalId)
      try {
        const rows = []
        for (const label of ['First', 'Second', 'Third']) {
          const visitor = await browser.newPage({
            extraHTTPHeaders: { 'x-e2e-client-ip': clientIp() },
          })
          const text = `${label} ${marker}`
          await widgetStartConversation(visitor, text)
          const uuid = await conversationWithMessage(text)
          rows.push({ visitor, text, uuid, id: conversationTypeId(uuid) })
        }
        const [first, second, outstanding] = rows
        await page.goto(inboxUrl({ view: 'all', q: marker }))
        await expect(listRows(page, marker)).toHaveCount(3, { timeout: 15_000 })
        await selectItems(page, rows)

        // One chat moved out of scope before send. The others fail only after send.
        await placeConv(outstanding.id, { teamId: people.teams.support })
        await runMacro(page, name, [first.id, second.id], [outstanding.id])
        await expect(page.getByText('2 updated, 1 failed')).toBeVisible()
        await expect(bulkBar(page).getByText('1 selected')).toBeVisible()
        for (const row of [first, second])
          await expectOneReply(row.visitor, row.uuid, answer, mate.principalUuid)
        expect((await messagesOf(outstanding.uuid)).map((m) => m.content)).toEqual([
          outstanding.text,
        ])
        expect((await conversationState(outstanding.uuid)).priority).toBe('none')

        await placeConv(outstanding.id, { teamId: null })
        await runMacro(page, name, [outstanding.id])
        await expect(page.getByText('Replied 1 item', { exact: true })).toBeVisible()
        await expect(bulkBar(page)).toHaveCount(0)
        for (const row of rows)
          await expectOneReply(row.visitor, row.uuid, answer, mate.principalUuid)
      } finally {
        await supportDb()`UPDATE macros SET deleted_at=now() WHERE id=${toUuid(id as `macro_${string}`)}`
      }
    }
  )

  test(
    'INB-76 a solo macro counts the reply as sent when assignment fails',
    { tag: '@core' },
    async ({ page: visitor, teammate, newTeammate, marker }) => {
      const { page, mate } = await teammate()
      const target = await newTeammate({ roleKey: 'support_lead' })
      const { name, answer, id } = await assignmentMacro(marker, target.principalId)
      try {
        await visitor.setExtraHTTPHeaders({ 'x-e2e-client-ip': clientIp() })
        await widgetStartConversation(visitor, marker)
        const uuid = await conversationWithMessage(marker)
        await openConversation(page, conversationTypeId(uuid), marker)
        await page.getByRole('heading', { level: 2 }).first().click()
        await page.keyboard.press('p')
        await expect(bulkBar(page).getByText('This conversation')).toBeVisible()
        await runMacro(page, name, [conversationTypeId(uuid)])
        await expect(page.getByText('Reply sent', { exact: true })).toBeVisible()
        await expect(bulkBar(page)).toHaveCount(0)
        await expectOneReply(visitor, uuid, answer, mate.principalUuid)
      } finally {
        await supportDb()`UPDATE macros SET deleted_at=now() WHERE id=${toUuid(id as `macro_${string}`)}`
      }
    }
  )

  test(
    'INB-75 a mixed conversation and ticket selection applies assign, priority and close to both kinds',
    {
      tag: '@nightly',
    },
    async ({ teammate, playwright, baseURL, customerEmail, marker }) => {
      test.setTimeout(60_000)
      const api = await ticketApi(playwright, baseURL)
      // A customer-ticket pair lists as its conversation; a back-office ticket
      // lists as a ticket. All tickets shows both kinds.
      const pair = await pairedCustomerTicket(api, customerEmail, `Pair ${marker}`)
      const backOffice = await createTicket(api, {
        title: `Back office ${marker}`,
        type: 'back_office',
      })
      const untouched = await createTicket(api, {
        title: `Left alone ${marker}`,
        type: 'back_office',
      })
      await api.dispose()
      const { page, mate } = await teammate()
      await page.goto(inboxUrl({ view: 'tickets_all', q: marker }))
      await expect(listRows(page, marker)).toHaveCount(3, { timeout: 15_000 })
      const rows = [
        { id: pair.conversationId, text: `Pair ${marker}` },
        { id: backOffice.id, text: `Back office ${marker}` },
      ]

      const bar = bulkBar(page)
      await selectItems(page, rows)
      await bar.getByRole('button', { name: 'Assign' }).click()
      await page.getByRole('menuitem', { name: 'Assign to me' }).click()
      await expect(page.getByText('Assigned 2 items')).toBeVisible({ timeout: 15_000 })

      await expect(bar).toHaveCount(0)
      await selectItems(page, rows)
      await bar.getByRole('button', { name: 'Priority' }).click()
      await page.getByRole('menuitem', { name: 'High' }).click()
      await expect(page.getByText('Updated 2 items')).toBeVisible({ timeout: 15_000 })

      await expect(bar).toHaveCount(0)
      await selectItems(page, rows)
      await bar.getByRole('button', { name: 'Close', exact: true }).click()
      await expect(page.getByText('Closed 2 items')).toBeVisible({ timeout: 15_000 })

      const conversation = await conversationState(
        toUuid(pair.conversationId as `conversation_${string}`)
      )
      expect(conversation.assigned_agent_principal_id).toBe(mate.principalUuid)
      expect(conversation.priority).toBe('high')
      expect(conversation.status).toBe('closed')
      const ticket = await ticketRow(backOffice.id)
      expect(ticket.assignee_principal_id).toBe(mate.principalUuid)
      expect(ticket.priority).toBe('high')
      expect(ticket.status_category).toBe('closed')
      const other = await ticketRow(untouched.id)
      // (A ticket created through the API starts with its creator assigned.)
      expect(other.assignee_principal_id).not.toBe(mate.principalUuid)
      expect(other.priority).not.toBe('high')
      expect(other.status_category).not.toBe('closed')
    }
  )
})
