/**
 * The workspace email footer: one plain text, saved on Settings > Email >
 * Sender, shown at the bottom of every email above the unsubscribe line.
 *
 * - EML-FOOTER-1 (@core, @isolated) an admin saves a footer on the Sender tab,
 *   the New comment sheet previews it, a real New comment email in the mailbox
 *   carries it above the unsubscribe line (html and plain text), and clearing
 *   it removes it from the next email.
 * - EML-FOOTER-2 (@nightly) a teammate without settings.manage cannot read or
 *   set it through REST or MCP, and nothing changes.
 * - EML-FOOTER-3 (@nightly, @isolated) over REST and MCP: set, read, trim, the
 *   300 character cap, and markup and links reach the email as plain text.
 *
 * The footer is workspace-wide, so the journeys that set one run in the
 * isolated job and put the settings back afterwards. The refusals write
 * nothing and run with the rest. Each journey that sends uses a fresh post and
 * customers, so every email found is the journey's own.
 */
import type { Page } from '@playwright/test'
import { test, expect } from '../../support/fixtures'
import { ISOLATED, ISOLATED_SKIP } from '../../support/automation'
import { supportDb } from '../../support/db'
import { expectJson, mcpCall, newTeammate } from '../../support/api-client'
import { waitForHydration } from '../../utils/helpers'
import { expectError, keyApi } from '../../product/api-rest'
import { ALL_SCOPES, oauthApi } from '../../product/mcp'
import {
  allEventsHandled,
  fn,
  followedPost,
  waitForMails,
} from '../../product/feedback-admin-notify'
import { withEmailSwitchesRestored } from '../../product/email-switches'

test.describe.configure({ timeout: 90_000 })

const FOOTER = 'Northwind Labs Ltd'
const FOOTER_LINE_2 = '20 Station Road, Leeds'

async function openSenderTab(page: Page) {
  await page.goto('/admin/settings/email?tab=sender')
  const box = page.getByLabel('Shown at the bottom of every email')
  await waitForHydration(box)
  // The saved text loads into the box before it can be edited.
  await expect(box).toBeEnabled()
  return box
}

async function storedMetadata(): Promise<string | null> {
  const [row] = await supportDb()`SELECT metadata FROM settings LIMIT 1`
  return (row.metadata as string | null) ?? null
}

test(
  'EML-FOOTER-1 a footer saved on the Sender tab shows in the preview and in the real New comment email above the unsubscribe line, and clearing it removes it',
  { tag: ['@core', '@isolated'] },
  async ({ playwright, browser, marker, asPerson, newTeammate: newMate }) => {
    test.skip(!ISOLATED, ISOLATED_SKIP)
    const mate = await newMate({ roleKey: 'admin', name: `Team ${marker}` })
    const actor = await mate.api(playwright)
    const fp = await followedPost(actor, browser, marker)
    const subject = `New comment on "${fp.title}"`
    try {
      await withEmailSwitchesRestored(async () => {
        const admin = await asPerson('admin')
        const box = await openSenderTab(admin)
        await expect(admin.getByText('Unsubscribe links always stay.')).toBeVisible()
        const save = admin.getByRole('button', { name: 'Save', exact: true })
        await expect(save).toBeDisabled()

        await box.fill(`  ${FOOTER}\n${FOOTER_LINE_2}  `)
        await save.click()
        await expect(save).toBeDisabled()
        await admin.reload()
        await expect(await openSenderTab(admin)).toHaveValue(`${FOOTER}\n${FOOTER_LINE_2}`)

        // The New comment sheet previews it, in the workspace's own words.
        await admin.goto('/admin/settings/email')
        await waitForHydration(admin.getByRole('searchbox', { name: 'Search emails' }))
        await admin.getByRole('button', { name: 'New comment', exact: true }).click()
        const sheet = admin.getByRole('dialog')
        await expect(sheet.getByTestId('email-preview-subject')).toBeVisible()
        const body = admin.frameLocator('iframe[title="Preview of New comment"]').locator('body')
        await expect(body).toContainText(FOOTER)
        await expect(body).toContainText(FOOTER_LINE_2)
        await sheet.getByRole('button', { name: 'Plain text' }).click()
        await expect(sheet.getByTestId('email-preview-text')).toContainText(FOOTER)

        // A real email carries it above the unsubscribe line and Powered by.
        await fn(fp.voter.api, 'createCommentFn', { postId: fp.postId, content: 'First reply' })
        const [first] = await waitForMails(fp.author.email, subject)
        expect(first.HTML).toContain(`${FOOTER}<br/>${FOOTER_LINE_2}`)
        const footerAt = first.HTML.indexOf(FOOTER)
        expect(footerAt).toBeGreaterThan(first.HTML.indexOf('First reply'))
        expect(footerAt).toBeLessThan(first.HTML.indexOf('/unsubscribe?token='))
        expect(first.Text).toContain(FOOTER)
        expect(first.Text.indexOf(FOOTER)).toBeLessThan(first.Text.indexOf('/unsubscribe?token='))
        expect(first.HTML).toContain('/unsubscribe?token=')

        // Cleared, the next email is the one it always was.
        await admin.goto('/admin/settings/email?tab=sender')
        const again = admin.getByLabel('Shown at the bottom of every email')
        await waitForHydration(again)
        await expect(again).toHaveValue(`${FOOTER}\n${FOOTER_LINE_2}`)
        await again.fill('')
        await admin.getByRole('button', { name: 'Save', exact: true }).click()
        await expect(admin.getByRole('button', { name: 'Save', exact: true })).toBeDisabled()

        await fn(fp.voter.api, 'createCommentFn', { postId: fp.postId, content: 'Second reply' })
        await allEventsHandled(fp.postId)
        const mails = await waitForMails(fp.author.email, subject, 2)
        const second = mails.find((m) => m.Text.includes('Second reply'))!
        expect(second.HTML).not.toContain(FOOTER)
        expect(second.Text).not.toContain(FOOTER)
        expect(second.HTML).toContain('/unsubscribe?token=')
      })
    } finally {
      await fp.close()
      await actor.dispose()
    }
  }
)

test(
  'EML-FOOTER-2 a teammate without settings.manage cannot read or set the footer through REST or MCP',
  { tag: '@nightly' },
  async ({ playwright, baseURL, marker }) => {
    const writer = newTeammate(`Changelog writer ${marker}`, ['changelog.manage', 'board.manage'])
    const key = await keyApi(playwright, baseURL, { creatorEmail: writer.email })
    const mcp = await oauthApi(playwright, baseURL, writer.email, ALL_SCOPES)
    try {
      const before = await storedMetadata()

      await expectError(await key.api.get('/api/v1/settings/email/footer'), 403, 'FORBIDDEN')
      await expectError(
        await key.api.patch('/api/v1/settings/email/footer', { data: { footer: 'Hijacked' } }),
        403,
        'FORBIDDEN'
      )
      const read = await mcpCall(mcp, 'get_email_footer', {})
      expect(read.isError).toBe(true)
      expect(read.text).toContain("'settings.manage'")
      const write = await mcpCall(mcp, 'set_email_footer', { footer: 'Hijacked' })
      expect(write.isError).toBe(true)
      expect(write.text).toContain("'settings.manage'")

      expect(await storedMetadata()).toBe(before)
    } finally {
      await key.api.dispose()
      await mcp.dispose()
    }
  }
)

test(
  'EML-FOOTER-3 REST and MCP set and read the footer, trim it, refuse past 300 characters, and the email shows markup and links as plain text',
  { tag: ['@nightly', '@isolated'] },
  async ({ playwright, baseURL, browser, marker, newTeammate: newMate, people }) => {
    test.skip(!ISOLATED, ISOLATED_SKIP)
    const owner = await keyApi(playwright, baseURL, { creatorEmail: people.people.admin.email })
    const mcp = await oauthApi(playwright, baseURL, people.people.admin.email, ALL_SCOPES)
    const mate = await newMate({ roleKey: 'admin', name: `Team ${marker}` })
    const actor = await mate.api(playwright)
    const fp = await followedPost(actor, browser, marker)
    const subject = `New comment on "${fp.title}"`
    try {
      await withEmailSwitchesRestored(async () => {
        const set = await expectJson(
          await owner.api.patch('/api/v1/settings/email/footer', {
            data: { footer: '  <b>Acme</b> & Co https://acme.test  ' },
          }),
          200
        )
        expect(set.data).toEqual({ footer: '<b>Acme</b> & Co https://acme.test' })
        expect(
          (await expectJson(await owner.api.get('/api/v1/settings/email/footer'), 200)).data
        ).toEqual({ footer: '<b>Acme</b> & Co https://acme.test' })

        // Markup and links are text: escaped, and never a link of their own.
        await fn(fp.voter.api, 'createCommentFn', { postId: fp.postId, content: 'Reply' })
        const [mail] = await waitForMails(fp.author.email, subject)
        expect(mail.HTML).toContain('&lt;b&gt;Acme&lt;/b&gt; &amp; Co https://acme.test')
        expect(mail.HTML).not.toContain('<b>Acme</b>')
        expect(mail.HTML).not.toContain('href="https://acme.test')
        expect(mail.Text).toContain('<b>Acme</b> & Co https://acme.test')

        // The cap is 300 characters, trimmed first.
        const exact = 'x'.repeat(300)
        await expectJson(
          await owner.api.patch('/api/v1/settings/email/footer', {
            data: { footer: ` ${exact} ` },
          }),
          200
        )
        const tooLong = await owner.api.patch('/api/v1/settings/email/footer', {
          data: { footer: 'y'.repeat(301) },
        })
        await expectError(tooLong, 400, 'VALIDATION_ERROR', /the most is 300/)
        await expectError(
          await owner.api.patch('/api/v1/settings/email/footer', { data: { footer: 7 } }),
          400,
          'VALIDATION_ERROR'
        )
        expect(
          (await expectJson(await owner.api.get('/api/v1/settings/email/footer'), 200)).data
        ).toEqual({ footer: exact })

        // MCP reads and changes the same footer; an empty one removes it.
        const read = await mcpCall(mcp, 'get_email_footer', {})
        expect(read.isError, read.text).toBe(false)
        expect(read.json.footer).toBe(exact)
        const cleared = await mcpCall(mcp, 'set_email_footer', { footer: '' })
        expect(cleared.isError, cleared.text).toBe(false)
        expect(
          (await expectJson(await owner.api.get('/api/v1/settings/email/footer'), 200)).data
        ).toEqual({ footer: '' })
      })
    } finally {
      await fp.close()
      await actor.dispose()
      await owner.api.dispose()
      await mcp.dispose()
    }
  }
)
