/**
 * Workflows as an admin manages them, and the guards that decide whether a
 * workflow runs: the workflows page, create/publish/pause/delete,
 * templates, the abandoned-journey card, the automated-actor loop
 * guard, audience, ticket triggers, manual runs, run history and macros.
 * Journeys WFL-01..86 (e2e-plan section 9).
 *
 * Workflows made by scripts are scoped to the test's own conversations and
 * deleted afterwards; workflows made in the UI are deleted in the UI.
 */
import { waitForHydration } from '../../utils/helpers'
import { toUuid } from '@quackback/ids'
import type { APIRequestContext, Locator, Page } from '@playwright/test'
import { test, expect } from '../../support/fixtures'
import { supportDb, pollFor } from '../../support/db'
import {
  attributeOf,
  conversationRow,
  createAttributeDefinition,
  createWorkflow,
  deleteWorkflow,
  doc,
  enableWidgetTickets,
  emailConversation,
  identifiedWidgetConversation,
  markerChain,
  messagesOf,
  openInboxThread,
  runEventKinds,
  runsFor,
  waitForDispatch,
  waitForRun,
  widgetStartConversation,
  withWorkflows,
} from '../../support/automation'

test.describe.configure({ timeout: 90_000 })

const WORKFLOWS_URL = '/admin/settings/workflows'

function wfUuid(id: string): string {
  return toUuid(id as `workflow_${string}`)
}

/** A workflow row includes separate edit, run history and menu buttons. */
function workflowRow(page: Page, name: string) {
  return page
    .locator('[data-workflow-row]')
    .filter({ has: page.getByRole('button', { name, exact: true }) })
}

/** Pick an item from a row's actions menu (retried past hydration). */
async function rowAction(page: Page, name: string, item: string): Promise<void> {
  const row = workflowRow(page, name)
  await expect(row).toBeVisible({ timeout: 20_000 })
  await expect(async () => {
    await row.getByRole('button', { name: `Actions for ${name}` }).click({ timeout: 2_000 })
    await expect(page.getByRole('menuitem', { name: item })).toBeVisible({ timeout: 1_500 })
  }).toPass({ timeout: 20_000 })
  if (item === 'Set live') {
    await expect(page.getByRole('menuitem', { name: 'Pause', exact: true })).toHaveCount(0)
  }
  await page.getByRole('menuitem', { name: item }).click()
  if (item === 'Set live' || item === 'Pause') {
    const dialog = page.getByRole('alertdialog')
    await expect(dialog.getByText(name, { exact: true })).toBeVisible()
    await expect(dialog.getByText('Message received', { exact: true })).toBeVisible()
    await expect(dialog).not.toContainText('Set priority')
    await dialog.getByRole('button', { name: item, exact: true }).click()
  }
}

/** Save the builder (a committed name change may already have saved itself). */
async function saveBuilder(page: Page, id: string, expectedName: string): Promise<void> {
  const name = page.getByRole('textbox', { name: 'Workflow name' })
  await waitForHydration(name)
  await expect(async () => {
    if (!(await page.getByRole('heading', { name: expectedName, exact: true }).isVisible())) {
      await name.fill(expectedName)
      await name.press('Enter')
    }
    // A committed name edit autosaves on drafts.
    const [row] = await supportDb()`SELECT name FROM workflows WHERE id = ${wfUuid(id)}`
    expect(row.name).toBe(expectedName)
  }).toPass({ timeout: 20_000 })
}

async function workflowStatus(id: string): Promise<{ status: string; deleted_at: Date | null }> {
  const [row] = await supportDb()`SELECT status, deleted_at FROM workflows WHERE id = ${wfUuid(id)}`
  return row as { status: string; deleted_at: Date | null }
}

test(
  'WFL-01 the workflows page shows its cards to managers and is refused to others',
  { tag: '@core' },
  async ({ asPerson, marker }) => {
    const admin = await asPerson('admin')
    await admin.goto(WORKFLOWS_URL)
    await expect(admin.getByRole('heading', { name: 'Workflows', exact: true })).toBeVisible({
      timeout: 20_000,
    })
    await expect(admin.getByText('Who replies first').first()).toBeVisible()
    await expect(admin.getByText('Abandoned journeys').first()).toBeVisible()
    await expect(admin.getByRole('button', { name: 'New workflow' })).toBeVisible()

    // Old automation URLs redirect into settings.
    await admin.goto('/admin/automation/workflows')
    await expect(admin).toHaveURL(/\/admin\/settings\/workflows$/, { timeout: 15_000 })
    await withWorkflows(
      [
        {
          name: `Redirect ${marker}`,
          class: 'background',
          triggerType: 'message.created',
          graph: markerChain(marker, []),
        },
      ],
      async ([id]) => {
        await admin.goto(`/admin/automation/workflows/${id}`)
        await expect(admin).toHaveURL(new RegExp(`/admin/settings/workflows/${id}$`), {
          timeout: 15_000,
        })
      }
    )

    // A teammate without workflow.manage is refused by the route guard.
    const noAccess = await asPerson('noAccess')
    await noAccess.goto(WORKFLOWS_URL)
    await expect(noAccess.getByText('Who replies first')).toHaveCount(0)
    await expect(noAccess.getByRole('button', { name: 'New workflow' })).toHaveCount(0)
  }
)

test(
  'WFL-02 creating a workflow from scratch saves a draft with one version by its creator',
  { tag: '@core' },
  async ({ asPerson, people, marker }) => {
    const admin = await asPerson('admin')
    await admin.goto(WORKFLOWS_URL)
    await expect(async () => {
      await admin.getByRole('button', { name: 'New workflow' }).click({ timeout: 2_000 })
      await expect(admin.getByRole('menu')).toBeVisible({ timeout: 1_500 })
    }).toPass({ timeout: 30_000 })
    await admin.getByRole('menuitem', { name: 'Create from scratch' }).click()
    await admin
      .getByRole('dialog')
      .getByRole('button', { name: /^New conversation/ })
      .click()
    await expect(admin).toHaveURL(/\/admin\/settings\/workflows\/workflow_[a-z0-9]+$/, {
      timeout: 15_000,
    })
    const id = admin.url().split('/').pop()!
    try {
      const sql = supportDb()
      const [row] =
        await sql`SELECT status, class, created_by FROM workflows WHERE id = ${wfUuid(id)}`
      expect(row.status).toBe('draft')
      const versions =
        await sql`SELECT created_by FROM workflow_versions WHERE workflow_id = ${wfUuid(id)}`
      expect(versions).toHaveLength(1)
      const adminUuid = toUuid(people.people.admin.principalId as `principal_${string}`)
      expect(versions[0].created_by).toBe(adminUuid)

      // Rename with stray spaces and save: the stored name is trimmed.
      const name = admin.getByRole('textbox', { name: 'Workflow name' })
      await expect(name).toHaveValue('Untitled workflow', { timeout: 15_000 })
      await name.fill(`   Draft ${marker}   `)
      await name.press('Enter')
      await saveBuilder(admin, id, `Draft ${marker}`)
      await expect
        .poll(
          async () => (await sql`SELECT name FROM workflows WHERE id = ${wfUuid(id)}`)[0].name,
          {
            timeout: 15_000,
          }
        )
        .toBe(`Draft ${marker}`)
      expect((await workflowStatus(id)).status).toBe('draft')
    } finally {
      deleteWorkflow(id)
    }
  }
)

// Keep dispatch enabled even when the workflow under test was the last live one.
async function expectInactive(request: APIRequestContext, id: string, from: string, text: string) {
  await withWorkflows(
    [
      {
        name: `Control ${text}`,
        class: 'background',
        triggerType: 'message.created',
        live: true,
        graph: markerChain(text, [
          { id: 'note', type: 'action', action: { type: 'add_note', body: 'Check this request' } },
        ]),
      },
    ],
    async ([control]) => {
      const chat = await emailConversation(request, from, text)
      await waitForDispatch(chat, 'message.created', 'succeeded', text)
      expect((await runsFor(chat, control)).map((r) => r.state)).toEqual(['done'])
      expect(
        (await messagesOf(chat)).filter((m) => m.content === 'Check this request')
      ).toMatchObject([{ is_internal: true }])
      expect(await runsFor(chat, id)).toHaveLength(0)
      expect((await conversationRow(chat)).priority).toBe('none')
    }
  )
}

test(
  'WFL-07 publish, pause and resume from the list: pause stops new runs at once',
  { tag: '@core' },
  async ({ asPerson, request, marker }) => {
    const id = await createWorkflow({
      name: `Lifecycle ${marker}`,
      class: 'background',
      triggerType: 'message.created',
      graph: markerChain(marker, [
        { id: 'p', type: 'action', action: { type: 'set_priority', priority: 'high' } },
      ]),
    })
    try {
      const admin = await asPerson('admin')
      await admin.goto(WORKFLOWS_URL)
      const name = `Lifecycle ${marker}`

      await rowAction(admin, name, 'Set live')
      await expect
        .poll(async () => (await workflowStatus(id)).status, { timeout: 10_000 })
        .toBe('live')
      await expect(workflowRow(admin, name).getByText('Live')).toBeVisible()
      const first = await emailConversation(
        request,
        `${marker}-1@customers.example`,
        `One ${marker}`
      )
      await waitForDispatch(first, 'message.created', 'succeeded', `One ${marker}`)
      expect((await runsFor(first, id)).map((r) => r.state)).toEqual(['done'])
      expect((await conversationRow(first)).priority).toBe('high')

      await rowAction(admin, name, 'Pause')
      await expect
        .poll(async () => (await workflowStatus(id)).status, { timeout: 10_000 })
        .toBe('paused')
      await expectInactive(request, id, `${marker}-2@customers.example`, `Two ${marker}`)

      await rowAction(admin, name, 'Set live')
      await expect
        .poll(async () => (await workflowStatus(id)).status, { timeout: 10_000 })
        .toBe('live')
      const third = await emailConversation(
        request,
        `${marker}-3@customers.example`,
        `Three ${marker}`
      )
      await waitForDispatch(third, 'message.created', 'succeeded', `Three ${marker}`)
      expect((await runsFor(third, id)).map((r) => r.state)).toEqual(['done'])
      expect((await conversationRow(third)).priority).toBe('high')
    } finally {
      deleteWorkflow(id)
    }
  }
)

test(
  'WFL-08 deleting a workflow hides it and stops dispatch; its runs and events stay',
  { tag: '@nightly' },
  async ({ asPerson, request, marker }) => {
    const name = `Delete me ${marker}`
    const id = await createWorkflow({
      name,
      class: 'background',
      triggerType: 'message.created',
      live: true,
      graph: markerChain(marker, [
        { id: 'p', type: 'action', action: { type: 'set_priority', priority: 'high' } },
      ]),
    })
    try {
      const before = await emailConversation(
        request,
        `${marker}-1@customers.example`,
        `Before ${marker}`
      )
      await waitForDispatch(before, 'message.created', 'succeeded', `Before ${marker}`)
      const [run] = await runsFor(before, id)
      expect(run.state).toBe('done')
      expect((await conversationRow(before)).priority).toBe('high')

      const admin = await asPerson('admin')
      await admin.goto(WORKFLOWS_URL)
      await rowAction(admin, name, 'Delete')
      await admin.getByRole('button', { name: 'Delete workflow' }).click()
      await expect(workflowRow(admin, name)).toBeHidden({ timeout: 10_000 })
      await expect
        .poll(async () => (await workflowStatus(id)).deleted_at, { timeout: 10_000 })
        .not.toBeNull()

      await expectInactive(request, id, `${marker}-2@customers.example`, `After ${marker}`)
      // History survives the delete.
      expect(await runsFor(before, id)).toHaveLength(1)
      expect(await runEventKinds(run.id)).toEqual(['started', 'completed'])
    } finally {
      if (!(await workflowStatus(id)).deleted_at) deleteWorkflow(id)
    }
  }
)

test(
  'WFL-86 build and preview a chat workflow, then continue or stop after a failed ticket step',
  { tag: '@core' },
  async ({ asPerson, browser, marker }) => {
    test.setTimeout(120_000)
    const admin = await asPerson('admin')
    admin.setDefaultTimeout(15_000)
    const button = (name: string) => admin.getByRole('button', { name, exact: true })
    const canvas = admin.getByRole('region', { name: 'Workflow canvas' })
    const panel = admin.getByRole('complementary')
    const trigger = canvas.locator('[data-step-id="trigger"]')
    const lanes = canvas.locator('.wf-lane')
    const invoice = lanes.nth(0)
    const delivery = lanes.nth(1)
    const opening = 'Thanks for your question.'
    const billing = 'We can help with your invoice.'
    const shipping = 'We will check the delivery date.'
    const revised = 'We will send a copy of your invoice.'
    const question = `Check my delivery ${marker}`
    const name = `Order help ${marker}`
    const choose = async (label: string, value: string) => {
      await panel.getByRole('combobox', { name: label, exact: true }).click()
      await admin.getByRole('option', { name: value, exact: true }).click()
    }
    const messageRule = async (value: string) => {
      await admin.getByRole('option', { name: 'Message body', exact: true }).click()
      await panel.getByPlaceholder('Text to match').fill(value)
    }
    const addStep = async (where: Locator, step: string) => {
      await where.getByRole('button', { name: 'Add step', exact: true }).click()
      await panel.getByRole('button', { name: step, exact: true }).click()
    }
    const editor = panel.locator('.ProseMirror[contenteditable="true"]')
    const addMessage = async (where: Locator, text: string) => {
      await addStep(where, 'Message')
      await editor.fill(text)
      await expect(where.getByText(text, { exact: true })).toBeVisible()
    }
    const publish = async (action: string) => {
      await button(action).click()
      const dialog = admin.getByRole('alertdialog')
      await expect(dialog).toContainText(name)
      await dialog.getByRole('button', { name: action, exact: true }).click()
      await expect(button('Pause')).toBeVisible()
    }
    await admin.goto(WORKFLOWS_URL)
    await waitForHydration(button('New workflow'))
    await button('New workflow').click()
    await admin.getByRole('menuitem', { name: 'Create from scratch' }).click()
    await admin
      .getByRole('dialog')
      .getByRole('button', { name: /^Message received/ })
      .click()
    await expect(admin).toHaveURL(/\/workflows\/workflow_[a-z0-9]+$/)
    const id = admin.url().split('/').pop()!
    try {
      await saveBuilder(admin, id, name)
      await trigger.click()
      await panel.locator('summary').filter({ hasText: 'Everyone' }).click()
      await panel.getByRole('button', { name: 'Add rule', exact: true }).click()
      await messageRule(marker)
      await panel.locator('.wf-advanced > summary').click()
      const policy = panel.getByRole('combobox', { name: 'If an action fails' })
      await expect(policy).toHaveText('Stop')
      await choose('If an action fails', 'Continue')
      await addMessage(canvas, opening)
      await addStep(canvas, 'Branch into paths')
      await invoice.locator('[data-path-key]').click()
      await panel.getByRole('combobox', { name: 'Choose a field' }).click()
      await messageRule('invoice')
      await addMessage(invoice, billing)
      await canvas.getByRole('button', { name: 'Add path' }).click()
      await delivery.locator('[data-path-key]').click()
      await panel.getByRole('combobox', { name: 'Choose a field' }).click()
      await messageRule('delivery')
      // The chosen status exists, but a fresh widget chat has no linked ticket.
      await addStep(delivery, 'Set ticket status')
      await choose('Choose ticket status', 'Resolved')
      await addMessage(delivery, shipping)

      await button('Test').click()
      await choose('Channel', 'Messenger')
      await panel.getByRole('textbox', { name: 'Message body' }).fill(question)
      await button('Run test').click()
      const receipt = panel.locator('.wf-receipt')
      await expect(receipt.getByText('Path matched')).toBeVisible()
      const steps = receipt.getByRole('listitem')
      await expect(steps).toHaveText([
        'Message received · Messenger',
        opening,
        'Message body contains delivery',
        'Set ticket status to Resolved',
        shipping,
      ])
      const preview = await steps.allTextContents()
      await button('Test').click()
      await publish('Set live')

      const inbox = await asPerson('admin')
      const chat = async (
        text: string,
        replies: string[],
        outcome: 'continue' | 'stop' | 'invoice'
      ) => {
        const customer = await browser.newPage()
        const conversation = await widgetStartConversation(customer, text)
        await waitForDispatch(conversation, 'message.created', 'succeeded', text)
        const runs = await runsFor(conversation, id)
        expect(runs.map((r) => r.state)).toEqual([outcome === 'stop' ? 'interrupted' : 'done'])
        expect(await runEventKinds(runs[0].id)).toEqual([
          'started',
          'block_sent',
          ...(outcome === 'invoice' ? [] : ['action_failed:set_ticket_status']),
          ...(outcome === 'stop' ? [] : ['block_sent', 'completed']),
        ])
        const transcript = [text, ...replies]
        expect(
          (await messagesOf(conversation)).filter((m) => !m.is_internal).map((m) => m.content)
        ).toEqual(transcript)
        await openInboxThread(inbox, conversation)
        for (const view of [customer, inbox]) {
          const bubbles = view.locator('[data-message-id]')
          await expect(bubbles).toHaveCount(transcript.length, { timeout: 15_000 })
          for (const [index, content] of transcript.entries()) {
            await expect(bubbles.nth(index).getByText(content, { exact: true })).toBeVisible()
          }
        }
        await customer.close()
      }
      await chat(question, [preview[1], preview[4]], 'continue')

      await admin.reload()
      await waitForHydration(trigger)
      for (const view of ['Rules', 'Flow']) {
        await button(view).click()
        await expect(button(view)).toHaveAttribute('aria-pressed', 'true')
        await expect(trigger).toContainText('Message received')
        await expect(canvas.getByText(opening, { exact: true })).toBeVisible()
        await expect(lanes.locator('.wf-path-label strong')).toHaveText([
          'Message body contains invoice',
          'Message body contains delivery',
          'Otherwise',
        ])
        await expect(invoice.locator('.wf-card small')).toHaveText([billing])
        await expect(delivery.locator('.wf-card small')).toHaveText(['Resolved', shipping])
      }
      await invoice.getByText(billing, { exact: true }).click()
      await editor.fill(revised)
      await button('Rules').click()
      await expect(invoice.locator('.wf-card small')).toHaveText([revised])
      await trigger.click()
      await expect(policy).toHaveText('Continue')
      await choose('If an action fails', 'Stop')
      await publish('Publish changes')
      await chat(`Another delivery ${marker}`, [opening], 'stop')
      await chat(`My invoice ${marker}`, [opening, revised], 'invoice')
    } finally {
      deleteWorkflow(id)
    }
  }
)

test(
  'WFL-84 check a run in the editor without publishing or losing a pending change',
  { tag: '@core' },
  async ({ asPerson, request, marker }) => {
    const name = `Triage ${marker}`
    await withWorkflows(
      [
        {
          name,
          class: 'background',
          triggerType: 'message.created',
          live: true,
          graph: markerChain(marker, [
            { id: 'priority', type: 'action', action: { type: 'set_priority', priority: 'low' } },
          ]),
        },
      ],
      async ([id]) => {
        const conversation = await emailConversation(request, `${marker}@customers.example`, marker)
        await waitForRun(conversation, id, 'done')
        const admin = await asPerson('admin')
        await admin.setViewportSize({ width: 390, height: 844 })
        await admin.goto(`${WORKFLOWS_URL}/${id}`)
        const input = admin.getByRole('textbox', { name: 'Workflow name' })
        await waitForHydration(input)
        await input.fill('New name')
        await input.press('Enter')
        await admin.getByRole('button', { name: 'Workflow options' }).click()
        await admin.getByRole('menuitem', { name: 'View runs' }).click()
        const sheet = admin.getByRole('dialog', { name: 'Run history' })
        await expect(sheet.getByText(name, { exact: true })).toBeVisible()
        await expect(sheet.getByText('Completed', { exact: true }).first()).toBeVisible()
        await admin.keyboard.press('Escape')
        await expect(sheet).toBeHidden()
        await expect(input).toHaveValue('New name')
        const [stored] =
          await supportDb()`SELECT name, status FROM workflows WHERE id = ${wfUuid(id)}`
        expect(stored).toMatchObject({ name, status: 'live' })
      }
    )
  }
)

test(
  'WFL-85 direct loads are styled before hydration and renaming keeps the status beside the title',
  { tag: '@smoke' },
  async ({ asPerson, marker }) => {
    const name = 'Route new conversations'
    await withWorkflows(
      [
        {
          name,
          class: 'background',
          triggerType: 'message.created',
          live: true,
          graph: markerChain(marker, [
            { id: 'priority', type: 'action', action: { type: 'set_priority', priority: 'low' } },
          ]),
        },
      ],
      async ([id]) => {
        const admin = await asPerson('admin')
        const url = `${WORKFLOWS_URL}/${id}`
        // Let the inline script reveal the streamed HTML, but keep the
        // client bundle (and any styles it imports) out of the first paint.
        const cold = await admin.context().newPage()
        await cold.route('**/*', (route) =>
          route.request().resourceType() === 'script' ? route.abort() : route.fallback()
        )
        await cold.goto(url)
        await expect(cold.getByRole('textbox', { name: 'Workflow name' })).toBeVisible()
        await expect(cold.locator('.wf-head')).toHaveCSS('display', 'grid')
        await expect(cold.locator('.wf-canvas')).toHaveCSS('container-name', 'wf-canvas')
        await cold.close()

        await admin.goto(url)
        const input = admin.getByRole('textbox', { name: 'Workflow name' })
        const badge = admin.locator('header').getByText('Live', { exact: true })
        await waitForHydration(input)
        const badgeLeft = () => badge.evaluate((el) => el.getBoundingClientRect().left)
        await admin.evaluate(() => document.fonts.ready)
        for (const width of [1680, 820, 320]) {
          await admin.setViewportSize({ width, height: 800 })
          await expect(badge).toBeInViewport({ ratio: 1 })
          const before = await badgeLeft()
          await input.focus()
          expect(await badgeLeft()).toBe(before)
          await input.fill('R')
          expect(await badgeLeft()).toBe(before)
          await input.fill('W'.repeat(120))
          await expect(badge).toBeInViewport({ ratio: 1 })
          await input.press('Escape')
          await expect(input).toHaveValue(name)
          await expect(admin.getByRole('button', { name: 'Pause', exact: true })).toBeVisible()
        }
      }
    )
  }
)

test(
  'WFL-10 each content save adds a version; History lists them and restore brings one back',
  { tag: '@nightly' },
  async ({ asPerson, marker }) => {
    const id = await createWorkflow({
      name: `Versions ${marker}`,
      live: false,
      class: 'background',
      triggerType: 'message.created',
      graph: markerChain(marker, []),
    })
    try {
      const admin = await asPerson('admin')
      await admin.goto(`${WORKFLOWS_URL}/${id}`)
      const name = admin.getByRole('textbox', { name: 'Workflow name' })
      await expect(name).toHaveValue(`Versions ${marker}`, { timeout: 15_000 })
      await saveBuilder(admin, id, `Versions two ${marker}`)
      const versions = async () =>
        (
          await supportDb()`SELECT count(*)::int AS n FROM workflow_versions WHERE workflow_id = ${wfUuid(id)}`
        )[0].n
      await expect.poll(versions, { timeout: 10_000 }).toBe(2)

      // An order-only change writes no version.
      await supportDb()`UPDATE workflows SET sort_order = 7 WHERE id = ${wfUuid(id)}`
      expect(await versions()).toBe(2)

      await admin.getByRole('button', { name: 'Workflow options' }).click()
      await admin.getByRole('menuitem', { name: 'Version history' }).click()
      const sheet = admin.getByRole('dialog', { name: 'Version history' })
      await expect(sheet).toBeVisible()
      // The admin's save is authored by name (the script-made first version has no author).
      const saved = sheet.getByRole('button', { name: new RegExp(`^Versions two ${marker}`) })
      await expect(saved).toBeVisible()
      await expect(saved).toContainText('Ada Admin')
      const original = sheet.getByRole('button', { name: new RegExp(`^Versions ${marker}`) })
      await expect(original).toBeVisible()
      await original.click()
      await expect(sheet.getByText(/\d+ nodes? ·/)).toBeVisible()
      await sheet.getByRole('button', { name: 'Restore this version' }).click()
      await admin.getByRole('button', { name: 'Restore', exact: true }).click()
      await expect
        .poll(
          async () =>
            (await supportDb()`SELECT name FROM workflows WHERE id = ${wfUuid(id)}`)[0].name,
          {
            timeout: 15_000,
          }
        )
        .toBe(`Versions ${marker}`)
      await expect.poll(versions, { timeout: 10_000 }).toBe(3)
    } finally {
      deleteWorkflow(id)
    }
  }
)

test(
  'WFL-12 a template opens the builder pre-filled and is saved as a draft',
  { tag: '@nightly' },
  async ({ asPerson }) => {
    const admin = await asPerson('admin')
    await admin.goto(WORKFLOWS_URL)
    const gallery = admin.getByRole('dialog', { name: 'Choose a template' })
    await expect(async () => {
      await admin.getByRole('button', { name: 'New workflow' }).click({ timeout: 2_000 })
      await expect(admin.getByRole('menu')).toBeVisible({ timeout: 1_500 })
    }).toPass({ timeout: 30_000 })
    await admin.getByRole('menuitem', { name: 'Create from template' }).click()
    await expect(gallery).toBeVisible()
    await gallery.getByRole('button', { name: 'Messages', exact: true }).click()
    await gallery.getByRole('searchbox').fill('bug')
    const card = gallery.getByRole('button', { name: /Offer a menu in chat/ })
    await expect(gallery.getByRole('button', { name: 'Report a bug' })).toHaveCount(0)
    await card.click()
    const preview = admin.getByRole('dialog', { name: 'Offer a menu in chat' })
    await preview.getByRole('button', { name: 'Report a bug' }).click()
    await expect(preview.getByRole('status').getByText(/^Create a ticket/)).toBeVisible()
    await preview.getByRole('button', { name: 'Billing', exact: true }).click()
    await expect(preview.getByRole('status').getByText(/^Create a ticket/)).toBeHidden()
    await expect(preview.getByRole('status').getByText(/^Assign a team/)).toBeVisible()
    await admin.keyboard.press('Escape')
    await expect(card).toBeFocused()
    await expect(gallery.getByRole('searchbox')).toHaveValue('bug')
    await card.press('Enter')
    await preview.getByRole('button', { name: 'Create draft' }).click()
    await expect(admin).toHaveURL(/\/admin\/settings\/workflows\/workflow_[a-z0-9]+$/, {
      timeout: 15_000,
    })
    const id = admin.url().split('/').pop()!
    try {
      await expect(admin.getByRole('textbox', { name: 'Workflow name' })).toHaveValue(
        'Offer a menu in chat',
        { timeout: 15_000 }
      )
      const canvas = admin.getByRole('region', { name: 'Workflow canvas' })
      await expect(
        canvas.getByRole('button', { name: 'Product question', exact: true })
      ).toBeVisible()
      const [row] = await supportDb()`SELECT status, class FROM workflows WHERE id = ${wfUuid(id)}`
      expect(row).toMatchObject({ status: 'draft', class: 'customer_facing' })
    } finally {
      deleteWorkflow(id)
    }
  }
)

test(
  'WFL-13 the abandoned-journey card shows its defaults and saved changes persist',
  {
    tag: ['@nightly', '@isolated'],
    annotation: {
      type: 'isolated',
      description: 'Turns on abandoned-journey auto-close workspace-wide (support-isolated job)',
    },
  },
  async ({ asPerson }) => {
    test.skip(process.env.E2E_SUPPORT_ISOLATED !== '1', 'runs in the support-isolated job')
    const [settings] = await supportDb()`SELECT metadata FROM settings LIMIT 1`
    const stored = settings?.metadata ? JSON.parse(settings.metadata as string) : {}
    const admin = await asPerson('admin')
    await admin.goto(WORKFLOWS_URL)
    const toggle = admin.getByRole('switch', { name: 'Auto-close abandoned journeys' })
    await expect(toggle).toBeVisible({ timeout: 20_000 })
    if (!JSON.stringify(stored).includes('bandoned')) {
      // Never saved: off, and the detail rows hidden until it is on.
      await expect(toggle).not.toBeChecked()
      await expect(admin.getByText('Wait before closing')).toHaveCount(0)
    }
    // Retried: a click before hydration lands on inert server-rendered HTML.
    await expect(async () => {
      if (!(await toggle.isChecked())) await toggle.click({ timeout: 2_000 })
      await expect(toggle).toBeChecked({ timeout: 2_000 })
    }).toPass({ timeout: 20_000 })
    // On: the detail rows appear with the default keep-if-email setting.
    const keep = admin.getByRole('switch', { name: 'Keep open if an email was captured' })
    await expect(keep).toBeVisible()
    await expect(admin.getByText('Wait before closing')).toBeVisible()
    await expect
      .poll(
        async () => {
          const [s] = await supportDb()`SELECT metadata FROM settings LIMIT 1`
          return String(s.metadata)
        },
        { timeout: 10_000 }
      )
      .toMatch(/"workflowAbandonedAutoClose": ?\{"enabled": ?true/)
    // The row commits before the save's response is sent, and the server drops
    // its cached settings in between: reload once the save has answered (the
    // switch is disabled until then), as a person would.
    await expect(toggle).toBeEnabled({ timeout: 20_000 })
    // Saved: still on after a reload.
    await admin.reload()
    await expect(admin.getByRole('switch', { name: 'Auto-close abandoned journeys' })).toBeChecked({
      timeout: 20_000,
    })
    await expect(
      admin.getByRole('switch', { name: 'Keep open if an email was captured' })
    ).toBeChecked()
  }
)

test(
  "WFL-16 a block message sent by workflow A never starts workflow B nor ends A's wait",
  { tag: '@core' },
  async ({ page, marker }) => {
    const blockText = `BLOCK-${marker}`
    await withWorkflows(
      [
        {
          name: `A ${marker}`,
          class: 'customer_facing',
          triggerType: 'message.created',
          live: true,
          graph: markerChain(`Visitor ${marker}`, [
            { id: 'say', type: 'message', body: doc(`${blockText} hello`) },
            { id: 'pause', type: 'wait', seconds: 3600 },
            { id: 'later', type: 'message', body: doc(`Later ${marker}`) },
          ]),
        },
        {
          name: `B ${marker}`,
          class: 'background',
          triggerType: 'message.created',
          live: true,
          graph: markerChain(blockText, [
            { id: 'p', type: 'action', action: { type: 'set_priority', priority: 'urgent' } },
          ]),
        },
      ],
      async ([a, b]) => {
        const conversationId = await widgetStartConversation(page, `Visitor ${marker}`)
        await expect(page.getByText(`${blockText} hello`)).toBeVisible({ timeout: 20_000 })
        const parked = await waitForRun(conversationId, a, 'waiting')
        // The block's own message.created was dispatched and ignored.
        await pollFor('the block message event', async () => {
          const [e] = await supportDb()`SELECT actor_type FROM events WHERE type = 'message.created'
          AND payload -> 'message' ->> 'content' LIKE ${`%${blockText}%`}`
          return e ?? null
        })
        await page.waitForTimeout(3_000)
        expect(await runsFor(conversationId, b)).toHaveLength(0)
        expect((await conversationRow(conversationId)).priority).toBe('none')
        const still = await runsFor(conversationId, a)
        expect(still.map((r) => r.state)).toEqual(['waiting'])
        expect(still[0].id).toBe(parked.id)
      }
    )
  }
)

test(
  'WFL-19 an audience limited to people with an email skips anonymous visitors',
  { tag: '@core' },
  async ({ browser, customerEmail, marker }) => {
    await withWorkflows(
      [
        {
          name: `Audience ${marker}`,
          class: 'customer_facing',
          triggerType: 'message.created',
          triggerSettings: { audience: { field: 'person.email', op: 'is_set' } },
          live: true,
          graph: markerChain(marker, [
            { id: 'hi', type: 'message', body: doc(`Known person ${marker}`) },
          ]),
        },
      ],
      async ([id]) => {
        // Identified: a host page signs the widget in as this test's own customer.
        const known = await (await browser.newContext()).newPage()
        const { widget, conversationId: knownConversation } = await identifiedWidgetConversation(
          known,
          { id: marker, email: customerEmail, name: 'Ida Identified' },
          `Identified ${marker}`
        )
        await waitForDispatch(
          knownConversation,
          'message.created',
          'succeeded',
          `Identified ${marker}`
        )
        expect((await runsFor(knownConversation, id)).map((r) => r.state)).toEqual(['done'])
        expect((await messagesOf(knownConversation)).map((m) => m.content)).toEqual([
          `Identified ${marker}`,
          `Known person ${marker}`,
        ])
        await expect(widget.getByText(`Known person ${marker}`)).toBeVisible({ timeout: 20_000 })

        // Anonymous: synthetic email only, so the audience never matches.
        const anon = await (await browser.newContext()).newPage()
        const anonConversation = await widgetStartConversation(anon, `Anonymous ${marker}`)
        await waitForDispatch(
          anonConversation,
          'message.created',
          'succeeded',
          `Anonymous ${marker}`
        )
        expect((await messagesOf(anonConversation)).map((m) => m.content)).toEqual([
          `Anonymous ${marker}`,
        ])
        expect(await runsFor(anonConversation, id)).toHaveLength(0)
        await expect(anon.getByText(`Known person ${marker}`)).toHaveCount(0)
      }
    )
  }
)

test(
  "WFL-28 a ticket trigger runs on the ticket's linked customer conversation",
  { tag: '@nightly' },
  async ({ page, customerEmail, marker }) => {
    await enableWidgetTickets()
    await withWorkflows(
      [
        {
          name: `Form ${marker}`,
          class: 'customer_facing',
          triggerType: 'message.created',
          live: true,
          graph: markerChain(marker, [
            { id: 'form', type: 'send_ticket_form', body: doc(`File it ${marker}`) },
          ]),
        },
        {
          name: `Ticket created ${marker}`,
          class: 'background',
          triggerType: 'ticket.created',
          live: true,
          graph: {
            nodes: [
              { id: 'trigger', type: 'trigger' },
              // Scoped to this test's own identified customer.
              {
                id: 'scope',
                type: 'condition',
                condition: { field: 'person.email', op: 'eq', value: customerEmail },
              },
              {
                id: 'note',
                type: 'action',
                action: { type: 'add_note', body: `Ticket seen ${marker}` },
              },
            ],
            edges: [
              { from: 'trigger', to: 'scope' },
              { from: 'scope', to: 'note' },
            ],
          },
        },
      ],
      async ([, ticketWorkflow]) => {
        const { widget } = await identifiedWidgetConversation(
          page,
          { id: marker, email: customerEmail, name: 'Tia Ticket' },
          `Need a ticket ${marker}`
        )
        const subject = widget.getByRole('textbox', { name: /Subject/ })
        await expect(subject).toBeVisible({ timeout: 20_000 })
        await subject.fill(`Ticket ${marker}`)
        await widget.getByRole('button', { name: 'Create ticket' }).click()

        // The ticket's linked customer conversation is where the run happens.
        const linked = await pollFor(
          'the ticket and its customer conversation',
          async () => {
            const [row] = await supportDb()`SELECT tc.conversation_id FROM tickets t
          JOIN ticket_conversations tc ON tc.ticket_id = t.id
          WHERE t.title = ${`Ticket ${marker}`} AND tc.ticket_type = 'customer'`
            return row ?? null
          },
          { timeoutMs: 20_000 }
        )
        const { fromUuid } = await import('@quackback/ids')
        const linkedId = fromUuid('conversation', linked.conversation_id as string)
        const run = await waitForRun(linkedId, ticketWorkflow, 'done', 30_000)
        await expect.poll(() => runEventKinds(run.id), { timeout: 10_000 }).toContain('completed')
        const note = (await messagesOf(linkedId)).find((m) => m.content === `Ticket seen ${marker}`)
        expect(note?.is_internal).toBe(true)
      }
    )
  }
)

test(
  'WFL-60 running a workflow from the inbox bypasses trigger guards and refuses a second customer-facing run',
  { tag: '@core' },
  async ({ asPerson, request, customerEmail, marker }) => {
    const name = `Manual ${marker}`
    await withWorkflows(
      [
        {
          name,
          class: 'customer_facing',
          // The audience never matches anyone, so only a manual run reaches it.
          triggerType: 'conversation.priority_changed',
          triggerSettings: {
            audience: {
              field: 'person.email',
              op: 'eq',
              value: `nobody-${marker}@nowhere.example`,
            },
          },
          live: true,
          graph: {
            nodes: [
              { id: 'trigger', type: 'trigger' },
              {
                id: 'ask',
                type: 'reply_buttons',
                body: doc(`Pick one ${marker}`),
                options: [{ key: 'ok', label: 'OK' }],
                allowTyping: true,
              },
            ],
            edges: [{ from: 'trigger', to: 'ask' }],
          },
        },
      ],
      async ([id]) => {
        const conversationId = await emailConversation(request, customerEmail, `Manual ${marker}`)
        const admin = await asPerson('admin')
        await openInboxThread(admin, conversationId)

        const runIt = async () => {
          await expect(async () => {
            await admin.getByRole('button', { name: 'Run a workflow' }).click({ timeout: 2_000 })
            await expect(admin.getByPlaceholder('Search workflows…')).toBeVisible({
              timeout: 1_500,
            })
          }).toPass({ timeout: 20_000 })
          await admin.getByPlaceholder('Search workflows…').fill(name)
          await admin.getByRole('option', { name: new RegExp(name) }).click()
        }

        await runIt()
        await expect(admin.getByText('Workflow started').first()).toBeVisible({ timeout: 15_000 })
        const run = await waitForRun(conversationId, id, 'waiting')
        expect(run.subject_principal_id).toBeNull()
        await expect(admin.getByText(`Pick one ${marker}`).first()).toBeVisible({ timeout: 15_000 })

        await runIt()
        await expect(
          admin
            .getByText('A customer-facing workflow is already active on this conversation.')
            .first()
        ).toBeVisible({ timeout: 15_000 })
        expect(await runsFor(conversationId, id)).toHaveLength(1)
      }
    )
  }
)

test(
  'WFL-62 find a failed action in a completed run and open the right customer conversation',
  { tag: '@core' },
  async ({ asPerson, request, marker }) => {
    const { generateId } = await import('@quackback/ids')
    const name = `Runs ${marker}`
    await withWorkflows(
      [
        {
          name,
          class: 'background',
          triggerType: 'message.created',
          triggerSettings: { onActionFailure: 'continue' },
          live: true,
          graph: markerChain(marker, [
            { id: 'p', type: 'action', action: { type: 'set_priority', priority: 'low' } },
            // Only the first conversation tries a tag that no longer exists.
            // The run completes, but the failed action still needs attention.
            {
              id: 'first',
              type: 'condition',
              condition: { field: 'message.body', op: 'contains', value: `First ${marker}` },
            },
            {
              id: 'tag',
              type: 'action',
              action: { type: 'add_tag', tagId: generateId('conversation_tag') },
            },
          ]),
        },
      ],
      async ([id]) => {
        const first = await emailConversation(
          request,
          `${marker}-1@customers.example`,
          `First ${marker}`
        )
        const run = await waitForRun(first, id, 'done')
        await expect.poll(() => runEventKinds(run.id)).toContain('action_failed:add_tag')
        const second = await emailConversation(
          request,
          `${marker}-2@customers.example`,
          `Second ${marker}`
        )
        await waitForRun(second, id, 'done')

        const admin = await asPerson('admin')
        await admin.goto(WORKFLOWS_URL)
        await rowAction(admin, name, 'View runs')
        const sheet = admin.getByRole('dialog')
        await expect(sheet).toBeVisible()
        const runs = sheet.getByRole('tab')
        const open = sheet.getByRole('link', { name: 'Open conversation' })
        await expect(runs).toHaveCount(2)
        await expect(runs.first()).toHaveAttribute('aria-selected', 'true')
        await expect(open).toHaveAttribute('href', new RegExp(second))
        await expect(sheet.getByRole('tabpanel')).toContainText('Completed')

        const filter = sheet.getByRole('button', { name: /Issues/ })
        await filter.click()
        await expect(runs).toHaveCount(1)
        await expect(runs.first()).toContainText('Action failed: Add tag')
        const events = sheet.getByRole('tabpanel').getByRole('listitem')
        await expect(events).toContainText(['Started', 'Action failed: Add tag', 'Completed'])
        await expect(open).toHaveAttribute('href', new RegExp(first))

        // Reading the final event in a short window should leave the thread in reach.
        await admin.setViewportSize({ width: 844, height: 230 })
        await sheet.getByRole('tabpanel').evaluate((panel) => {
          panel.scrollTop = panel.scrollHeight
        })
        await expect(events.last()).toBeInViewport({ ratio: 0.95 })
        await expect(open).toBeInViewport({ ratio: 0.95 })

        // Resizing keeps the same run and filter. A single timeline expands
        // inline so a long list cannot push the selected details off screen.
        await admin.setViewportSize({ width: 390, height: 844 })
        const failed = sheet.getByRole('button', { name: /Done.*Action failed: Add tag/ })
        await expect(failed).toHaveAttribute('aria-expanded', 'true')
        await failed.click()
        await expect(open).toHaveCount(0)
        await failed.click()

        // Filtering starts at the newest matching run, even if the previous
        // timeline was scrolled to its last event on a small phone.
        await admin.setViewportSize({ width: 320, height: 375 })
        await sheet.getByRole('listitem').last().scrollIntoViewIfNeeded()
        await filter.click()
        await expect(open).toHaveAttribute('href', new RegExp(second))
        const newest = sheet.getByRole('button', { name: /Done/ }).first()
        await expect(newest).toBeInViewport({ ratio: 0.95 })
        await sheet.getByRole('listitem').last().scrollIntoViewIfNeeded()
        await filter.click()
        await expect(failed).toBeInViewport({ ratio: 0.95 })
        await expect(open).toHaveAttribute('href', new RegExp(first))

        await admin.setViewportSize({ width: 390, height: 844 })
        await open.click()
        await expect(admin).toHaveURL(
          (url) => url.pathname === '/admin/inbox' && url.searchParams.get('i') === first
        )
        await expect(
          admin.locator('[data-message-id]').filter({ hasText: `First ${marker}` })
        ).toBeVisible({ timeout: 15_000 })
      }
    )
  }
)

test(
  'WFL-82 a cold inbound email gets one auto-acknowledgement; a repeat sender inside the bucket gets none',
  {
    tag: ['@core', '@isolated'],
    annotation: {
      type: 'isolated',
      description: 'Turns on the email auto-acknowledgement workspace-wide (support-isolated job)',
    },
  },
  async ({ request, customerEmail, marker }) => {
    test.skip(process.env.E2E_SUPPORT_ISOLATED !== '1', 'runs in the support-isolated job')
    const { mailTo, getMail, getMailHeaders } = await import('../../support/mailpit')
    // Turn the setting on (settings.metadata.emailAutoAck), as the toggle does.
    await supportDb()`UPDATE settings SET metadata = (
        COALESCE(NULLIF(metadata, '')::jsonb, '{}'::jsonb) || '{"emailAutoAck":{"enabled":true}}'::jsonb
      )::text`
    await supportDb()`DELETE FROM kv_store WHERE key LIKE '%settings%'`

    const subject = `Order question ${marker}`
    const messageId = `<${marker}-1@customers.example>`
    const { sendInboundEmail, supportInboxAddress } = await import('../../support/inbound-email')
    const res = await sendInboundEmail(request, {
      from: customerEmail,
      to: supportInboxAddress(),
      subject,
      text: `Hello ${marker}`,
      messageId,
    })
    expect(res.status()).toBe(200)
    const ack = await pollFor(
      'the auto-acknowledgement',
      async () => (await mailTo(customerEmail)).find((m) => m.Subject === `Re: ${subject}`) ?? null,
      { timeoutMs: 20_000 }
    )
    const full = await getMail(ack.ID)
    expect(full.Text).toContain('We received your email and will get back to you shortly.')
    const headers = await getMailHeaders(ack.ID)
    expect(headers['Auto-Submitted']?.[0]).toBe('auto-replied')
    expect(headers['Precedence']?.[0]).toBe('auto_reply')
    expect(headers['In-Reply-To']?.[0]).toBe(messageId)

    // Two more cold mails from the same sender: the bucket allows two acks an hour.
    for (const n of [2, 3]) {
      await sendInboundEmail(request, {
        from: customerEmail,
        to: supportInboxAddress(),
        subject: `${subject} ${n}`,
        text: `Again ${n} ${marker}`,
        messageId: `<${marker}-${n}@customers.example>`,
      })
    }
    await expect
      .poll(
        async () =>
          (await mailTo(customerEmail)).filter((m) => m.Subject.startsWith(`Re: ${subject}`))
            .length,
        {
          timeout: 15_000,
        }
      )
      .toBe(2)
    await new Promise((r) => setTimeout(r, 3_000))
    expect(
      (await mailTo(customerEmail)).filter((m) => m.Subject.startsWith(`Re: ${subject}`))
    ).toHaveLength(2)
  }
)

test(
  'WFL-83 applying a macro runs its actions as the teammate and skips a failing one',
  { tag: '@core' },
  async ({ asPerson, request, people, customerEmail, marker }) => {
    const key = await createAttributeDefinition({
      key: `e2e_macro_${Date.now().toString(36)}`,
      label: `Macro attr ${marker}`,
      fieldType: 'text',
    })
    const macroName = `Macro ${marker}`
    const sql = supportDb()
    const { generateId } = await import('@quackback/ids')
    const macroId = toUuid(generateId('macro'))
    await sql`INSERT INTO macros (id, name, body, scope, actions, created_by_principal_id)
    VALUES (${macroId}, ${macroName}, ${`Thanks for writing ${marker}`}, 'support',
            ${sql.json([
              { type: 'set_priority', priority: 'high' },
              // A tag that does not exist: this action fails and is skipped.
              { type: 'add_tag', tagId: generateId('conversation_tag') },
              { type: 'set_attribute', key, value: 'from-macro' },
              { type: 'snooze', preset: 'tomorrow' },
            ])},
            ${toUuid(people.people.admin.principalId as `principal_${string}`)})`
    try {
      const conversationId = await emailConversation(request, customerEmail, `Macro ${marker}`)
      const admin = await asPerson('admin')
      await openInboxThread(admin, conversationId)
      await expect(async () => {
        await admin.getByRole('button', { name: 'Macros' }).click({ timeout: 2_000 })
        await expect(admin.getByPlaceholder('Search macros…')).toBeVisible({ timeout: 1_500 })
      }).toPass({ timeout: 20_000 })
      await admin.getByPlaceholder('Search macros…').fill(macroName)
      await admin.getByRole('option', { name: new RegExp(macroName) }).click()

      await expect(admin.getByText(/^Applied: /).first()).toBeVisible({ timeout: 15_000 })
      const toast = await admin
        .getByText(/^Applied: /)
        .first()
        .textContent()
      expect(toast).not.toMatch(/tag/i)

      const row = await conversationRow(conversationId)
      expect(row.priority).toBe('high')
      expect(row.status).toBe('snoozed')
      const until = new Date(String(row.snoozed_until))
      expect(until.getTime()).toBeGreaterThan(Date.now())
      expect(until.getTime() - Date.now()).toBeLessThan(2 * 24 * 60 * 60 * 1000)
      expect(await attributeOf(conversationId, key)).toMatchObject({
        v: 'from-macro',
        src: 'teammate',
      })
    } finally {
      await sql`UPDATE macros SET deleted_at = now() WHERE id = ${macroId}`
    }
  }
)
