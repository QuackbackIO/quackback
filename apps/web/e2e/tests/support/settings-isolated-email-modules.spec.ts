/**
 * Emails follow their product. These flip workspace-wide product switches, so
 * every test is `@isolated` (the support-isolated job, one worker, a database
 * of its own) and puts the flags back in `finally`.
 *
 * Journeys:
 * - EML-GATE-1 SLA warning emails stop while Support (inbox and tickets) is off
 * - EML-GATE-2 SLA breach emails stop while Support is off
 * - EML-GATE-3 Feedback emails keep flowing: the Feedback switch cannot be
 *   turned off in the product (a stored `feedback: false` is read as on), so
 *   the email gate never starves a live workspace
 *
 * Each SLA test sends one email with Support on (so the test can see mail),
 * then switches Support off and checks the next one is never sent. An absence
 * is asserted only after the app has fully handled the event.
 */
import { test, expect } from '../../support/fixtures'
import { pollFor, supportDb } from '../../support/db'
import { ISOLATED, ISOLATED_SKIP } from '../../support/automation'
import { isolatedSettingsBaseline, withSettings } from '../../support/isolated-settings'
import { waitForEventHandled } from '../../support/bells'
import { linksIn } from '../../support/mailpit'
import { runSweep } from '../../support/sweeps'
import {
  apiAs,
  ensureDefaultSla,
  fnOk,
  fullMailTo,
  isoMinutesFromNow,
  retireTeammate,
  seedPerson,
  setStampFields,
  startEmailConversation,
  waitForStamp,
  withSlaTimerLock,
  type SeededPerson,
} from '../../support/sla-csat'
import { fn, followedPost, waitForMails } from '../../product/feedback-admin-notify'
import { resolveFeatureFlags } from '../../../src/lib/server/domains/settings/settings.types'
import { statusIdBySlug } from '../../product/feedback-admin'

const baseline = isolatedSettingsBaseline()

test.beforeEach(async () => {
  test.skip(!ISOLATED, ISOLATED_SKIP)
  test.setTimeout(180_000)
  await baseline.apply()
})

test.afterEach(async () => {
  await baseline.restore()
})

const SUPPORT_OFF = { supportInbox: false, supportTickets: false }

test.describe('emails follow their product', { tag: '@isolated' }, () => {
  /** An email conversation assigned to `agent`, ready for a sweep to find. */
  async function assignedConversation(
    request: Parameters<typeof startEmailConversation>[0],
    admin: Parameters<typeof fnOk>[0],
    marker: string,
    customer: SeededPerson,
    agent: SeededPerson
  ) {
    const conversation = await startEmailConversation(request, marker, { customer })
    await waitForStamp(conversation.uuid, 'the default stamp', () => true)
    await fnOk(admin, 'assignConversationFn', {
      conversationId: conversation.id,
      assignTo: agent.principalId,
    })
    return conversation
  }

  const slaMails = async (address: string, conversationId: string, subject: string) =>
    (await fullMailTo(address)).filter(
      (m) =>
        m.Subject.startsWith(subject) &&
        linksIn(m).some((l) => l.endsWith(`/admin/inbox?i=${conversationId}`))
    )

  for (const kind of [
    {
      id: 'EML-GATE-1',
      what: 'warning',
      event: 'sla.approaching_breach',
      subject: 'SLA at risk',
      tag: '@core',
      due: () => isoMinutesFromNow(5),
    },
    {
      id: 'EML-GATE-2',
      what: 'breach',
      event: 'sla.breached',
      subject: 'SLA breached',
      tag: '@nightly',
      due: () => isoMinutesFromNow(-1),
    },
  ] as const) {
    test(
      `${kind.id} the SLA ${kind.what} email is sent with Support on and not while Support is off`,
      { tag: kind.tag },
      async ({ playwright, request, marker }) => {
        const admin = await apiAs(playwright, 'admin')
        await ensureDefaultSla(admin)
        const agent = await seedPerson(marker, 'teammate', { tag: 'a' })
        const customer = await seedPerson(marker, 'customer')
        try {
          await withSlaTimerLock(admin, async () => {
            // Support on: the assignee is emailed.
            const sent = await assignedConversation(request, admin, `${marker}-on`, customer, agent)
            await setStampFields('conversations', sent.uuid, { firstResponseDueAt: kind.due() })
            await runSweep(request, 'workflow-sweep')
            await pollFor(`the ${kind.what} email with Support on`, async () => {
              const m = await slaMails(agent.email, sent.id, kind.subject)
              return m.length ? m : null
            })
            await waitForEventHandled(sent.id, { type: kind.event })

            // Support off: the clock fires, the event is handled, no email.
            const held = await assignedConversation(
              request,
              admin,
              `${marker}-off`,
              customer,
              agent
            )
            await withSettings({ feature_flags: SUPPORT_OFF }, async () => {
              await setStampFields('conversations', held.uuid, { firstResponseDueAt: kind.due() })
              await runSweep(request, 'workflow-sweep')
              await waitForEventHandled(held.id, { type: kind.event, timeoutMs: 60_000 })
            })
            expect(await slaMails(agent.email, held.id, kind.subject)).toHaveLength(0)
            // The control is still there.
            expect((await slaMails(agent.email, sent.id, kind.subject)).length).toBeGreaterThan(0)
          })
        } finally {
          await admin.dispose()
          await retireTeammate(agent)
        }
      }
    )
  }

  test(
    'EML-GATE-3 feedback emails are still sent when a stored flag says Feedback is off',
    { tag: '@nightly' },
    async ({ playwright, browser, marker, newTeammate }) => {
      const actor = await newTeammate({ roleKey: 'admin', name: `Actor ${marker}` })
      const actorApi = await actor.api(playwright)
      const fp = await followedPost(actorApi, browser, marker)
      try {
        await withSettings({ feature_flags: { feedback: false } }, async () => {
          await fn(actorApi, 'changePostStatusFn', {
            id: fp.postId,
            statusId: await statusIdBySlug('in_progress'),
          })
          const [mail] = await waitForMails(fp.author.email, 'Your feedback is now')
          expect(mail.Text).toContain(fp.title)
          // The stored value really says off, and the app still resolves it as on.
          const [row] = await supportDb()<{ feature_flags: string }[]>`
            SELECT feature_flags FROM settings LIMIT 1`
          expect(JSON.parse(row.feature_flags).feedback).toBe(false)
          expect(resolveFeatureFlags(row.feature_flags).feedback).toBe(true)
        })
      } finally {
        await fp.close()
        await actorApi.dispose()
      }
    }
  )
})
