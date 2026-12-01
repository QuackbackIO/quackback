import type { EmailBranding } from '@quackback/email'
import { logger } from '@/lib/server/logger'
import { emailPaletteFromBranding } from '@/lib/shared/theme/email-palette'
import type { ThemeConfig } from '@/lib/shared/theme/types'

const log = logger.child({ component: 'email-branding' })

const DEFAULT_LOOK: EmailBranding = {
  wordmarkUrl: null,
  logoUrl: null,
  workspaceName: null,
  palette: null,
  paleLogoUrls: [],
  footerText: null,
}

/**
 * The workspace brand for one email send: the portal's main colour as an
 * all-hex palette (null when the workspace has none), the square logo, the
 * portal wordmark, the workspace name, the footer text, and which of the logos are too pale to
 * read on the white card (judged once per image, pale-logo.ts), all from one
 * read of the cached settings row. No row in scope (a pooled send outside any
 * workspace) is the default look, quietly. Never throws: a failed read sends
 * the email in the default look.
 */
export async function resolveWorkspaceEmailBranding(): Promise<EmailBranding> {
  try {
    const [
      { findSettingsCached, parseJsonOrNull },
      { getEmailSafeUrl },
      { paleEmailLogoKeys },
      { resolveEmailFooter },
    ] = await Promise.all([
      import('@/lib/server/domains/settings/settings.helpers'),
      import('@/lib/server/storage/s3'),
      import('./pale-logo'),
      import('@/lib/server/domains/settings/settings.email-footer'),
    ])
    const row = await findSettingsCached()
    if (!row) return DEFAULT_LOOK
    const config = parseJsonOrNull<ThemeConfig>(row.brandingConfig)
    // Same rule as the portal header: the wordmark shows only in custom-logo mode.
    const wordmarkKey = row.headerDisplayMode === 'custom_logo' ? row.headerLogoKey : null
    const wordmarkUrl = getEmailSafeUrl(wordmarkKey)
    const logoUrl = getEmailSafeUrl(row.logoKey)
    // Only logos an email can show are judged.
    const paleKeys = await paleEmailLogoKeys(row, [
      wordmarkUrl ? wordmarkKey : null,
      logoUrl ? row.logoKey : null,
    ])
    return {
      wordmarkUrl,
      logoUrl,
      workspaceName: row.name,
      palette: emailPaletteFromBranding(config),
      paleLogoUrls: paleKeys.map((key) => getEmailSafeUrl(key)).filter((u) => u !== null),
      footerText: resolveEmailFooter(row.metadata ?? null),
    }
  } catch (err) {
    log.warn({ err }, 'email branding read failed; sending in the default look')
    return DEFAULT_LOOK
  }
}
