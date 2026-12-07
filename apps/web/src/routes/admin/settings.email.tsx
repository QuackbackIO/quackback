import { createFileRoute, redirect } from '@tanstack/react-router'
import { z } from 'zod'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { isProductEnabled } from '@/lib/shared/types/settings'
import { assertSettingsPageAccess } from '@/lib/shared/settings-page-access'
// Type only: the tabs module is imported by the loader, so the route's own
// code (which every page's entry bundle carries) stays small.
import type { EMAIL_SETTINGS_TABS } from '@/lib/shared/email-settings-tabs'
import { WorkspaceEmailPage } from '@/components/admin/settings/workspace-email-page'
import { readBatch } from '@/lib/client/queries/read-batch'
import { warmQuery } from '@/lib/client/queries/warm-query'
import { adminPageHead } from '@/lib/client/admin-head'
import { seedAdminAreas } from '@/lib/shared/i18n'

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
    // The tabs and the switches (which every way into the page can read),
    // imported here so they stay out of the entry bundle every page loads.
    const [{ emailTabsFor, resolveEmailTab }, { emailSwitchQueries }] = await Promise.all([
      import('@/lib/shared/email-settings-tabs'),
      import('@/lib/client/queries/email-switches'),
    ])
    const tabs = emailTabsFor(permissions)
    const tab = resolveEmailTab(deps.tab, tabs)
    const ensure = readBatch(queryClient)
    await ensure(emailSwitchQueries.list())
    if (tab === 'sender' && tabs.includes('sender')) {
      // The Sender tab's reads, made only when it is open.
      const [{ channelSettingsQueries: channels }, { emailChannelConfigQuery }] = await Promise.all(
        [
          import('@/lib/client/queries/channel-settings'),
          import('@/lib/client/queries/channel-accounts'),
        ]
      )
      await Promise.all([
        warmQuery(ensure, emailChannelConfigQuery()),
        warmQuery(ensure, channels.emailStatus()),
      ])
    }
    return {
      tabs,
      tab,
      ...(await seedAdminAreas(
        context.personLocale,
        'adminWorkspaceSettings',
        'adminDomainSettings'
      )),
    }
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
