import type { EmailBranding } from '@quackback/email'
import { logger } from '@/lib/server/logger'
import { emailPaletteFromBranding } from '@/lib/shared/theme/email-palette'

const log = logger.child({ component: 'email-branding' })

const DEFAULT_LOOK: EmailBranding = {
  wordmarkUrl: null,
  logoUrl: null,
  workspaceName: null,
  palette: null,
}

/**
 * The workspace brand for one email send: the portal's main colour as an
 * all-hex palette (null when the workspace has none), the square logo, the
 * portal wordmark and the workspace name. Never throws: a failed read sends
 * the email in the default look.
 */
export async function resolveWorkspaceEmailBranding(): Promise<EmailBranding> {
  try {
    const [{ getBrandingConfig }, { findSettingsCached }, { getEmailSafeUrl }] = await Promise.all([
      import('@/lib/server/domains/settings/settings.media'),
      import('@/lib/server/domains/settings/settings.helpers'),
      import('@/lib/server/storage/s3'),
    ])
    const [config, row] = await Promise.all([getBrandingConfig(), findSettingsCached()])
    if (!row) return DEFAULT_LOOK
    return {
      // Same rule as the portal header: the wordmark shows only in custom-logo mode.
      wordmarkUrl:
        row.headerDisplayMode === 'custom_logo' ? getEmailSafeUrl(row.headerLogoKey) : null,
      logoUrl: getEmailSafeUrl(row.logoKey),
      workspaceName: row.name,
      palette: emailPaletteFromBranding(config),
    }
  } catch (err) {
    log.warn({ err }, 'email branding read failed; sending in the default look')
    return DEFAULT_LOOK
  }
}
