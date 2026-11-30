/**
 * The tabs of Settings > Email and what each needs. Emails (the switches)
 * opens to anyone who can change at least one email switch; Sender (the
 * addresses email comes from) keeps the workspace sending permission, so it
 * shows only to a viewer who holds that too.
 */
import type { QueryClient } from '@tanstack/react-query'
import { PERMISSIONS, type PermissionKey } from './permissions'
import { EMAIL_PAGE_PERMISSIONS } from './email-sending-permissions'
import { DEFAULT_FEATURE_FLAGS, isProductEnabled, type FeatureFlags } from './types/settings'

export const EMAIL_SETTINGS_TABS = ['emails', 'sender'] as const
export type EmailSettingsTab = (typeof EMAIL_SETTINGS_TABS)[number]

/** The Send from card's anchor (the same as `SEND_FROM_ANCHOR`). */
const SEND_FROM_HASH = 'send-from'

/**
 * Any one of these opens a tab. Sender names `PERMISSIONS.SETTINGS_MANAGE`
 * (EMAIL_SENDING_PERMISSION) directly, so the settings access test reads it.
 */
const TAB_PERMISSIONS: Record<EmailSettingsTab, readonly PermissionKey[]> = {
  emails: EMAIL_PAGE_PERMISSIONS,
  sender: [PERMISSIONS.SETTINGS_MANAGE],
}

/** The permissions any one of which gives a viewer `tab`. */
export function emailTabPermissions(tab: EmailSettingsTab): readonly PermissionKey[] {
  return TAB_PERMISSIONS[tab]
}

/** The tabs this viewer has, in order. */
export function emailTabsFor(permissions: readonly string[] | undefined): EmailSettingsTab[] {
  return EMAIL_SETTINGS_TABS.filter((tab) =>
    TAB_PERMISSIONS[tab].some((permission) => permissions?.includes(permission) ?? false)
  )
}

/** The tab asked for when the viewer has it; otherwise their first. */
export function resolveEmailTab(
  requested: string | undefined,
  tabs: readonly EmailSettingsTab[]
): EmailSettingsTab {
  if (requested && (tabs as readonly string[]).includes(requested))
    return requested as EmailSettingsTab
  return tabs[0] ?? 'emails'
}

/**
 * Whether a link with no tab is an old link to the Send from card
 * (`/admin/settings/email#send-from`, or a surface's own row), which now
 * lives on the Sender tab.
 */
export function isOldSenderLink(tab: string | undefined, hash: string | undefined): boolean {
  if (tab) return false
  const anchor = (hash ?? '').replace(/^#/, '')
  return anchor === SEND_FROM_HASH || anchor.startsWith(`${SEND_FROM_HASH}-`)
}

/**
 * Where an old link to the Send from card lands: the anchor to open on the
 * Sender tab, or null when the link names a tab (the viewer's own choice) or
 * the viewer has no Sender tab.
 */
export function oldSenderLinkTarget(
  requestedTab: string | undefined,
  hash: string,
  tabs: readonly EmailSettingsTab[]
): string | null {
  if (!tabs.includes('sender') || !isOldSenderLink(requestedTab, hash)) return null
  return hash.replace(/^#/, '')
}

/** The Emails tab's list of switches, as the query cache keys it. */
export const EMAIL_SWITCHES_QUERY_KEY = ['settings', 'email-switches'] as const

/**
 * Read the Emails tab's switches again. For a module page's own email switch
 * (moderation decisions, changelog, status, automatic reply), which writes
 * the same setting. Kept here, in a module every admin page already loads.
 */
export function invalidateEmailSwitches(queryClient: Pick<QueryClient, 'invalidateQueries'>) {
  return queryClient.invalidateQueries({ queryKey: EMAIL_SWITCHES_QUERY_KEY })
}

/** A part of the product whose emails have a group (or a sub-group) of their own. */
export type EmailModule = 'feedback' | 'support' | 'tickets' | 'changelog' | 'status'

/**
 * Whether a module's emails are listed: the same resolved flags on the Emails
 * tab (its groups) and the Sender tab (its rows). Tickets follow their own flag.
 */
export function emailModuleOn(
  flags: Partial<FeatureFlags> | null | undefined,
  module: EmailModule
): boolean {
  if (module === 'tickets') return (flags ?? DEFAULT_FEATURE_FLAGS).supportTickets === true
  return isProductEnabled(flags, module)
}
