/**
 * Status incidents and the support inbox: a conversation linked to an
 * incident from the inbox sidebar gets the planned reply once when the
 * incident resolves, and the incident page shows it.
 *
 * Journeys: STA-A-68, STA-A-69, STA-A-70.
 *
 * Every test makes its own service, incident and conversations (named by
 * marker). The reply goes out on the job queue the app runs itself.
 */
import type { APIRequestContext } from '@playwright/test'
import { test, expect } from '../../support/fixtures'
import { callServerFn, personApi } from '../../support/server-fns'
import { newTeammate } from '../../support/api-client'
import { mintSession } from '../../support/teammates'
import { pollFor } from '../../support/db'
import { supportEnv } from '../../support/env'
import { detailsPanel, messagesOf, openConversation, seedConversation } from '../../support/inbox'
import {
  createIncident,
  createService,
  deleteMadeIncidents,
  must,
  openAdmin,
  postUpdate,
} from '../../product/status'

test.describe.configure({ timeout: 90_000 })

let admin: APIRequestContext

test.beforeEach(async ({ playwright }) => {
  admin = await personApi(playwright, 'admin')
})
test.afterEach(async () => {
  await deleteMadeIncidents(admin)
  await admin.dispose()
})

/** The replies the bulk send wrote into a conversation. */
async function linkedReplies(conversationUuid: string) {
  return (await messagesOf(conversationUuid)).filter(
    (m) => m.sender_type === 'agent' && m.metadata?.statusIncidentLinkId
  )
}

async function openIncident(marker: string) {
  const service = await createService(admin, `${marker} Checkout`)
  return createIncident(admin, {
    title: `${marker} Checkout is unavailable`,
    services: [[service.id, 'major_outage']],
  })
}

test(
  'STA-A-68 link a conversation from the inbox, resolve, and the customer gets the reply once',
  { tag: '@core' },
  async ({ asPerson, marker }) => {
    const incident = await openIncident(marker)
    const convo = await seedConversation(marker, { messages: [`${marker} checkout is broken`] })
    const closed = await seedConversation(`${marker}-closed`, { status: 'closed' })

    const ui = await asPerson('admin')
    await ui.setViewportSize({ width: 1920, height: 1080 })
    await openConversation(ui, convo.id, `${marker} checkout is broken`)
    const panel = detailsPanel(ui)
    const section = panel.getByTestId('status-incident-link')
    await section.getByTestId('link-incident').click()
    await ui.getByRole('textbox', { name: 'Search open incidents' }).fill(marker)
    await ui.getByRole('button', { name: new RegExp(`${marker} Checkout is unavailable`) }).click()

    // The sidebar shows the incident and the reply planned for everyone linked.
    await expect(
      section.getByRole('link', { name: `${marker} Checkout is unavailable` })
    ).toBeVisible()
    await expect(section.getByText(/1 conversation linked/)).toBeVisible()
    const reply = section.getByTestId('planned-reply')
    await expect(reply.getByText('Reply to 1 conversation when resolved')).toBeVisible()
    await reply.getByRole('textbox').fill(`${marker} all fixed, thanks for waiting`)
    await reply.getByRole('button', { name: 'Save reply' }).click()
    await expect(reply.getByRole('button', { name: 'Save reply' })).toHaveCount(0)

    // A closed conversation linked too is skipped, never reopened.
    const linked = await callServerFn<{ ok: boolean }>(admin, 'linkConversationToIncidentFn', {
      conversationId: closed.id,
      targetId: incident.id,
    })
    expect(linked.data).toMatchObject({ ok: true })

    await postUpdate(admin, incident.id, 'resolved', `${marker} fixed`)

    const [sent] = await pollFor(
      'the linked reply',
      async () => {
        const rows = await linkedReplies(convo.uuid)
        return rows.length > 0 ? rows : null
      },
      { timeoutMs: 30_000 }
    )
    expect(sent.content).toBe(`${marker} all fixed, thanks for waiting`)
    expect(await linkedReplies(closed.uuid)).toHaveLength(0)

    // The customer sees it in the conversation, and it went out once.
    await openConversation(ui, convo.id, `${marker} checkout is broken`)
    await expect(ui.getByText(`${marker} all fixed, thanks for waiting`).first()).toBeVisible()
    await expect(section.getByTestId('linked-reply-state')).toHaveText(/^Replied/)
    expect(await linkedReplies(convo.uuid)).toHaveLength(1)

    // The incident page lists both, the results, and the first link in the timeline.
    await openAdmin(ui, `/admin/status/incidents/${incident.id}`)
    const card = ui.getByTestId('linked-conversations')
    await expect(card.getByText('Replied to 1 conversation')).toBeVisible()
    await expect(card.getByText('Skipped: the conversation was closed')).toBeVisible()
    await expect(ui.getByText('First conversation linked from the inbox')).toBeVisible()
    await expect(ui.getByText('Replied to 1 linked conversation')).toBeVisible()
  }
)

test(
  'STA-A-69 a conversation links to one open incident at a time, and unlinks',
  { tag: '@core' },
  async ({ marker }) => {
    const first = await openIncident(`${marker}-a`)
    const second = await openIncident(`${marker}-b`)
    const convo = await seedConversation(marker)

    const linked = await must<{ ok: boolean; linkId: string }>(
      admin,
      'linkConversationToIncidentFn',
      { conversationId: convo.id, targetId: first.id }
    )
    expect(linked.ok).toBe(true)
    const elsewhere = await must<{ ok: boolean; reason: string }>(
      admin,
      'linkConversationToIncidentFn',
      { conversationId: convo.id, targetId: second.id }
    )
    expect(elsewhere).toMatchObject({ ok: false, reason: 'linked_elsewhere' })

    expect(
      await must(admin, 'unlinkConversationFromIncidentFn', { linkId: linked.linkId })
    ).toMatchObject({ ok: true })
    expect(
      await must(admin, 'linkConversationToIncidentFn', {
        conversationId: convo.id,
        targetId: second.id,
      })
    ).toMatchObject({ ok: true })

    // Resolving the first sends nothing to a conversation no longer linked to it.
    await postUpdate(admin, first.id, 'resolved', `${marker} fixed`)
    await postUpdate(admin, second.id, 'resolved', `${marker} fixed`)
    await pollFor(
      'the reply for the second incident',
      async () => ((await linkedReplies(convo.uuid)).length > 0 ? true : null),
      { timeoutMs: 30_000 }
    )
    expect(await linkedReplies(convo.uuid)).toHaveLength(1)
  }
)

test(
  'STA-A-70 linking needs the incident (status publish) and the conversation (reply)',
  { tag: '@core' },
  async ({ playwright, marker }) => {
    const incident = await openIncident(marker)
    const convo = await seedConversation(marker)
    const signedIn = async (permissions: string[]) => {
      const t = newTeammate(`${marker} ${permissions.join(' ')}`, permissions)
      return playwright.request.newContext({
        baseURL: supportEnv().baseUrl,
        storageState: await mintSession(t.userId),
      })
    }

    const inboxOnly = await signedIn([
      'conversation.view',
      'conversation.view_all',
      'conversation.reply',
    ])
    const refusal = await callServerFn(inboxOnly, 'linkConversationToIncidentFn', {
      conversationId: convo.id,
      targetId: incident.id,
    })
    expect(refusal.ok).toBe(false)
    expect(refusal.raw).toMatch(/status_page\.publish/)
    const search = await callServerFn(
      inboxOnly,
      'searchLinkableIncidentsFn',
      { query: marker },
      { method: 'GET' }
    )
    expect(search.ok).toBe(false)

    const statusOnly = await signedIn(['status_page.publish'])
    const noReply = await callServerFn(statusOnly, 'linkConversationToIncidentFn', {
      conversationId: convo.id,
      targetId: incident.id,
    })
    expect(noReply.ok).toBe(false)
    expect(noReply.raw).toMatch(/conversation\.reply/)
    // It still reads the incident page, without opening any conversation.
    await must(admin, 'linkConversationToIncidentFn', {
      conversationId: convo.id,
      targetId: incident.id,
    })
    const page = await must<{ conversations: unknown[]; hiddenCount: number }>(
      statusOnly,
      'listIncidentLinksFn',
      { targetId: incident.id },
      { method: 'GET' }
    )
    expect(page).toMatchObject({ conversations: [], hiddenCount: 1 })

    await inboxOnly.dispose()
    await statusOnly.dispose()
  }
)
