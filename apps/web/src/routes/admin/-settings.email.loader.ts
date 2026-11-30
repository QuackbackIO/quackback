/**
 * The loader of Settings → Email, kept out of the route file: a route's
 * loader ships in the entry bundle every page loads (only its component is
 * split off), so the route imports this when it runs instead.
 */
import type { QueryClient } from '@tanstack/react-query'
import { emailTabsFor, resolveEmailTab } from '@/lib/shared/email-settings-tabs'
import { emailSwitchQueries } from '@/lib/client/queries/email-switches'
import { readBatch } from '@/lib/client/queries/read-batch'
import { warmQuery } from '@/lib/client/queries/warm-query'

export async function loadEmailSettings(
  permissions: readonly string[] | undefined,
  queryClient: QueryClient,
  requestedTab: string | undefined
) {
  const tabs = emailTabsFor(permissions)
  const tab = resolveEmailTab(requestedTab, tabs)
  const ensure = readBatch(queryClient)
  // The switches, which every way into the page can read.
  await ensure(emailSwitchQueries.list())
  if (tab === 'sender' && tabs.includes('sender')) {
    // The Sender tab's reads, made only when it is open.
    const [{ channelSettingsQueries: channels }, { emailChannelConfigQuery }] = await Promise.all([
      import('@/lib/client/queries/channel-settings'),
      import('@/lib/client/queries/channel-accounts'),
    ])
    await Promise.all([
      warmQuery(ensure, emailChannelConfigQuery()),
      warmQuery(ensure, channels.emailStatus()),
    ])
  }
  return { tabs, tab }
}
