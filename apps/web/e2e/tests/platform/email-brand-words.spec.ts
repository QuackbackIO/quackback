/**
 * Account emails speak in the workspace's voice: the subject and the header
 * name the workspace, never the product. And the layout every branded email
 * shares asks dark-mode mail apps to keep its light colours.
 *
 * Journeys: EML-BRAND-8.
 */
import { test, expect, WORKSPACE, portalUser, anonApi, resetLink } from '../../product/auth'
import { getMail, mailTo } from '../../support/mailpit'
import { colourSchemeMetas } from '../../product/email-brand'

test(
  'EML-BRAND-8 a password reset email names the workspace, not the product',
  { tag: '@nightly' },
  async ({ playwright, customerEmail }) => {
    await portalUser(playwright, customerEmail)
    const api = await anonApi(playwright)
    try {
      await resetLink(api, customerEmail)
    } finally {
      await api.dispose()
    }
    const summary = (await mailTo(customerEmail)).find((m) => m.Subject.startsWith('Reset your'))!
    expect(summary.Subject).toBe(`Reset your ${WORKSPACE} password`)
    expect(summary.Subject).not.toContain('Quackback')

    const mail = await getMail(summary.ID)
    // The header logo is labelled with the workspace name too.
    expect(mail.HTML).not.toMatch(/<img[^>]*alt="Quackback"/)
    expect(colourSchemeMetas(mail.HTML)).toEqual({
      'color-scheme': 'light',
      'supported-color-schemes': 'light',
    })
  }
)
