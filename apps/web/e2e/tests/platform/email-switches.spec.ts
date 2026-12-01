/**
 * Workspace email switches over the REST API and MCP: turning an email off
 * stops it for everyone while the in-app notice still arrives, the four older
 * switches keep their own settings (the changelog card shows the change), a
 * locked email refuses, and a teammate may change only their own module's
 * emails.
 *
 * Journeys: EML-SWITCH-1 (@isolated), EML-SWITCH-2 (@isolated), EML-SWITCH-4,
 * EML-SWITCH-5. EML-SWITCH-3 (tickets) is in
 * tests/support/settings-isolated-email-switches.spec.ts.
 *
 * A switch is workspace-wide, so the journeys that turn one off run in the
 * isolated job and put every switch back afterwards. The refusals write
 * nothing and run with the rest.
 */
import { test, expect } from '../../support/fixtures'
import { ISOLATED, ISOLATED_SKIP } from '../../support/automation'
import { supportDb } from '../../support/db'
import { mcpCall, newTeammate } from '../../support/api-client'
import { patchSettings } from '../../support/isolated-settings'
import { bellsFor, waitForBells } from '../../support/bells'
import { emailLogFor } from '../../support/mailpit'
import { waitForHydration } from '../../utils/helpers'
import { expectError, keyApi } from '../../product/api-rest'
import { ALL_SCOPES, oauthApi } from '../../product/mcp'
import {
  allEventsHandled,
  fn,
  followedPost,
  mailsWith,
  waitForMails,
} from '../../product/feedback-admin-notify'
import {
  listSwitches,
  patchSwitch,
  setSwitch,
  withEmailSwitchesRestored,
} from '../../product/email-switches'

test.describe.configure({ timeout: 90_000 })

async function changelogEmailsDisabled(): Promise<unknown> {
  const [row] = await supportDb()`SELECT metadata FROM settings LIMIT 1`
  const meta = JSON.parse(String(row.metadata ?? '{}')) as Record<string, unknown>
  return (meta.changelogSettings as Record<string, unknown> | undefined)?.emailsDisabled
}

test(
  'EML-SWITCH-1 turning off New comment stops the comment email, and the bell still arrives',
  { tag: ['@core', '@isolated'] },
  async ({ playwright, baseURL, browser, marker, newTeammate: newMate, people }) => {
    test.skip(!ISOLATED, ISOLATED_SKIP)
    const owner = await keyApi(playwright, baseURL, { creatorEmail: people.people.admin.email })
    const mate = await newMate({ roleKey: 'admin', name: `Team ${marker}` })
    const actor = await mate.api(playwright)
    const fp = await followedPost(actor, browser, marker)
    const subject = `New comment on "${fp.title}"`
    try {
      await withEmailSwitchesRestored(async () => {
        await setSwitch(owner.api, 'feedback.new_comment', false)

        await fn(fp.voter.api, 'createCommentFn', { postId: fp.postId, content: 'First reply' })
        await waitForBells(fp.author.principalId, fp.postId, (rows) =>
          rows.some((r) => r.type === 'comment_created' && r.body === 'First reply')
        )
        await allEventsHandled(fp.postId)
        expect(await mailsWith(fp.author.email, subject)).toEqual([])
        expect(
          (await emailLogFor(fp.author.email)).filter((r) => r.email_type === 'NewCommentEmail')
        ).toEqual([])

        // On again, the next comment is emailed: the follower was always due one.
        await setSwitch(owner.api, 'feedback.new_comment', true)
        await fn(fp.voter.api, 'createCommentFn', { postId: fp.postId, content: 'Second reply' })
        const [mail] = await waitForMails(fp.author.email, subject)
        expect(mail.Text).toContain('Second reply')
        expect(mail.Text).not.toContain('First reply')
        expect(
          (await bellsFor(fp.author.principalId, fp.postId)).filter(
            (r) => r.type === 'comment_created'
          )
        ).toHaveLength(2)
      })
    } finally {
      await fp.close()
      await actor.dispose()
      await owner.api.dispose()
    }
  }
)

test(
  'EML-SWITCH-2 a changelog manager turns off New changelog entry through the API, and the changelog settings card shows it',
  { tag: ['@nightly', '@isolated'] },
  async ({ playwright, baseURL, asPerson, marker }) => {
    test.skip(!ISOLATED, ISOLATED_SKIP)
    const writer = newTeammate(`Changelog writer ${marker}`, [
      'changelog.manage',
      'changelog.view_draft',
    ])
    const key = await keyApi(playwright, baseURL, { creatorEmail: writer.email })
    try {
      await withEmailSwitchesRestored(async () => {
        await patchSettings({ metadata: { 'changelogSettings.emailsDisabled': false } })
        const rows = await listSwitches(key.api)
        expect(rows.find((r) => r.id === 'changelog.new_entry')).toMatchObject({
          on: true,
          canChange: true,
        })
        expect(rows.find((r) => r.id === 'tickets.resolved')?.canChange).toBe(false)

        await setSwitch(key.api, 'changelog.new_entry', false)
        // The changelog keeps its own setting; the switch writes it.
        expect(await changelogEmailsDisabled()).toBe(true)
        const admin = await asPerson('admin')
        await admin.goto('/admin/settings/changelog')
        const send = admin.getByRole('switch', { name: 'Send changelog emails' })
        await waitForHydration(send)
        await expect(send).not.toBeChecked()

        await setSwitch(key.api, 'changelog.new_entry', true)
        expect(await changelogEmailsDisabled()).toBe(false)
        await admin.reload()
        await expect(admin.getByRole('switch', { name: 'Send changelog emails' })).toBeChecked()
        expect((await listSwitches(key.api)).find((r) => r.id === 'changelog.new_entry')?.on).toBe(
          true
        )
      })
    } finally {
      await key.api.dispose()
    }
  }
)

test(
  'EML-SWITCH-4 an email that is always sent cannot be turned off, over REST or MCP',
  { tag: '@nightly' },
  async ({ playwright, baseURL, people }) => {
    const owner = await keyApi(playwright, baseURL, { creatorEmail: people.people.admin.email })
    try {
      const before = await supportDb()`SELECT metadata FROM settings LIMIT 1`
      await expectError(
        await patchSwitch(owner.api, 'security.magic_link', false),
        423,
        'EMAIL_PURPOSE_LOCKED'
      )
      await expectError(
        await patchSwitch(owner.api, 'support.team_reply', false),
        423,
        'EMAIL_PURPOSE_LOCKED'
      )
      await expectError(await patchSwitch(owner.api, 'feedback.nope', false), 404, 'NOT_FOUND')
      const mcp = await mcpCall(owner.api, 'set_email_switch', {
        purpose_id: 'support.rating_request',
        on: false,
      })
      expect(mcp.isError).toBe(true)
      expect(mcp.text).toContain('EMAIL_PURPOSE_LOCKED')

      const rows = await listSwitches(owner.api)
      expect(rows.find((r) => r.id === 'security.magic_link')).toMatchObject({
        mode: 'always',
        on: true,
        canChange: false,
      })
      const after = await supportDb()`SELECT metadata FROM settings LIMIT 1`
      expect(after[0].metadata).toBe(before[0].metadata)
    } finally {
      await owner.api.dispose()
    }
  }
)

test(
  'EML-SWITCH-5 a support lead cannot turn off the changelog email, a changelog manager cannot turn off a ticket email, and a teammate with no email permission cannot read the switches',
  { tag: '@nightly' },
  async ({ playwright, baseURL, marker }) => {
    // The support lead signs in to an MCP client as themselves (their own
    // permissions); the others use a personal REST key.
    const lead = newTeammate(`Support lead ${marker}`, ['channel_account.manage'])
    const leadMcp = await oauthApi(playwright, baseURL, lead.email, ALL_SCOPES)
    const writer = newTeammate(`Changelog writer ${marker}`, ['changelog.manage'])
    const writerKey = await keyApi(playwright, baseURL, { creatorEmail: writer.email })
    const author = newTeammate(`Author ${marker}`, ['post.create'])
    const authorKey = await keyApi(playwright, baseURL, { creatorEmail: author.email })
    try {
      const before = await supportDb()`SELECT metadata FROM settings LIMIT 1`

      const listed = await mcpCall(leadMcp, 'get_email_switches', { module: 'support' })
      expect(listed.isError, listed.text).toBe(false)
      const support = listed.json.switches as Array<{ id: string; canChange: boolean }>
      expect(support.find((r) => r.id === 'support.automatic_reply')?.canChange).toBe(true)
      const refused = await mcpCall(leadMcp, 'set_email_switch', {
        purpose_id: 'changelog.new_entry',
        on: false,
      })
      expect(refused.isError).toBe(true)
      expect(refused.text).toContain("'changelog.manage'")

      const rows = await listSwitches(writerKey.api)
      expect(rows.find((r) => r.id === 'changelog.new_entry')?.canChange).toBe(true)
      expect(rows.find((r) => r.id === 'tickets.resolved')?.canChange).toBe(false)
      await expectError(
        await patchSwitch(writerKey.api, 'tickets.resolved', false),
        403,
        'FORBIDDEN'
      )

      await expectError(
        await authorKey.api.get('/api/v1/settings/email/switches'),
        403,
        'FORBIDDEN'
      )
      const after = await supportDb()`SELECT metadata FROM settings LIMIT 1`
      expect(after[0].metadata).toBe(before[0].metadata)
    } finally {
      await leadMcp.dispose()
      await writerKey.api.dispose()
      await authorKey.api.dispose()
    }
  }
)
