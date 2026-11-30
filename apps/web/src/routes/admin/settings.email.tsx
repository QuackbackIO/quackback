import { createFileRoute, redirect } from '@tanstack/react-router'
import { z } from 'zod'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { isProductEnabled } from '@/lib/shared/types/settings'
import { assertSettingsPageAccess } from '@/lib/shared/settings-page-access'
// Type only: the tabs module comes with the loader (./-settings.email.loader),
// so the route's own code, which every page's entry bundle carries, stays small.
import type { EMAIL_SETTINGS_TABS } from '@/lib/shared/email-settings-tabs'
import { WorkspaceEmailPage } from '@/components/admin/settings/workspace-email-page'
import { adminPageHead } from '@/lib/client/admin-head'

const searchSchema = z.object({
  // Emails (the switches, the default) or Sender (the addresses).
  tab: z
    .enum(['emails', 'sender'] as const satisfies typeof EMAIL_SETTINGS_TABS)
    .optional()
    .catch(undefined),
})

/**
 * Settings → Email: which emails this workspace sends, and the addresses they
 * come from. Not behind any product, since feedback, changelog and status
 * email send whether or not Support is on. Opens to anyone who can change at
 * least one email switch; the Sender tab keeps the workspace sending permission.
 */
export const Route = createFileRoute('/admin/settings/email')({
  head: adminPageHead('Email settings'),
  validateSearch: searchSchema,
  // Someone who runs the support inbox but not the workspace's sending, sent
  // to the Sender tab (links to sending domains from bells and older emails),
  // lands on the inbox settings they can change instead.
  beforeLoad: ({ context, search }) => {
    const permissions = context.permissions ?? []
    if (
      search.tab === 'sender' &&
      !permissions.includes(PERMISSIONS.SETTINGS_MANAGE) &&
      permissions.includes(PERMISSIONS.CHANNEL_ACCOUNT_MANAGE) &&
      isProductEnabled(context.settings?.featureFlags, 'support')
    ) {
      throw redirect({ to: '/admin/settings/channels/email' })
    }
  },
  loaderDeps: ({ search }) => ({ tab: search.tab }),
  loader: async ({ context, deps }) => {
    const { permissions, queryClient } = context
    assertSettingsPageAccess(permissions, '/admin/settings/email')
    const { loadEmailSettings } = await import('./-settings.email.loader')
    return loadEmailSettings(permissions, queryClient, deps.tab)
  },
  component: EmailSettingsRoute,
})

function EmailSettingsRoute() {
  // The loader re-runs when the tab asked for changes (loaderDeps), so its
  // resolved tab always matches the search.
  const { tabs, tab } = Route.useLoaderData()
  const search = Route.useSearch()
  return <WorkspaceEmailPage tab={tab} requestedTab={search.tab} tabs={tabs} />
}
