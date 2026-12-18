/**
 * The Channels settings pages warm, from their loaders, every read their
 * cards make on first paint, so the pages render complete from the document
 * and the browser fetches nothing more for them after hydration. A read the
 * viewer's permissions don't cover is left to the card, as before.
 */
import { QueryClient } from '@tanstack/react-query'
import { describe, expect, it, vi } from 'vitest'
import { githubChannelStatusQuery } from '@/integrations/github/ui/github-channel-status-query'
import { PERMISSIONS, type PermissionKey } from '@/lib/shared/permissions'
import { Route as HubRoute } from '../admin/settings.channels'
import { Route as EmailRoute } from '../admin/settings.channels_.email'
import { Route as WorkspaceEmailRoute } from '../admin/settings.email'
import { Route as GitHubRoute } from '../admin/settings.channels_.github'

type LoaderFn = (ctx: {
  context: Record<string, unknown>
  deps: Record<string, unknown>
}) => Promise<unknown>
const loaderOf = (route: unknown) => (route as { options: { loader: LoaderFn } }).options.loader

async function warmedKeys(
  route: unknown,
  permissions: PermissionKey[],
  deps: Record<string, unknown> = {}
) {
  const keys: string[] = []
  const queryClient = {
    ensureQueryData: vi.fn((opts: { queryKey: readonly unknown[] }) => {
      keys.push(JSON.stringify(opts.queryKey))
      return Promise.resolve(undefined)
    }),
  }
  await loaderOf(route)({ context: { queryClient, permissions }, deps })
  return keys
}

const key = (...parts: string[]) => JSON.stringify(parts)

describe('channels settings loaders', () => {
  it('hub: warms the configs and the email and GitHub status', async () => {
    const keys = await warmedKeys(HubRoute, [PERMISSIONS.SETTINGS_MANAGE])
    expect(keys).toEqual(
      expect.arrayContaining([
        key('settings', 'widgetConfig'),
        key('settings', 'portalConfig'),
        key('settings', 'email-channel-status'),
        key('settings', 'github-channel-status'),
      ])
    )
  })

  it('hub: never warms the routing switch, which lives on the Workflows page', async () => {
    const keys = await warmedKeys(HubRoute, [
      PERMISSIONS.SETTINGS_MANAGE,
      PERMISSIONS.ROUTING_MANAGE,
    ])
    expect(
      keys.some((k) => k.includes('onversation-routing') || k.includes('conversationRouting'))
    ).toBe(false)
  })

  it('email: warms every card on the page', async () => {
    const keys = await warmedKeys(EmailRoute, [
      PERMISSIONS.CHANNEL_ACCOUNT_MANAGE,
      PERMISSIONS.SETTINGS_MANAGE,
    ])
    expect(keys).toEqual(
      expect.arrayContaining([
        key('settings', 'spamFilterConfig'),
        key('email-channel-config'),
        key('email-auto-ack'),
        key('email-activity'),
      ])
    )
  })

  it('email: leaves the transport status to Settings → Email, where its card now is', async () => {
    const keys = await warmedKeys(EmailRoute, [
      PERMISSIONS.CHANNEL_ACCOUNT_MANAGE,
      PERMISSIONS.SETTINGS_MANAGE,
    ])
    expect(keys).not.toContain(key('settings', 'email-channel-status'))
    expect(keys).toContain(key('email-activity'))
  })

  it('workspace email: the Sender tab warms the addresses and the transport status', async () => {
    const keys = await warmedKeys(WorkspaceEmailRoute, [PERMISSIONS.SETTINGS_MANAGE], {
      tab: 'sender',
    })
    expect(keys).toEqual(
      expect.arrayContaining([
        key('settings', 'email-switches'),
        key('email-channel-config'),
        key('settings', 'email-channel-status'),
      ])
    )
  })

  it('workspace email: the Emails tab reads only the switches', async () => {
    for (const permissions of [[PERMISSIONS.SETTINGS_MANAGE], [PERMISSIONS.CHANGELOG_MANAGE]]) {
      expect(await warmedKeys(WorkspaceEmailRoute, permissions)).toEqual([
        key('settings', 'email-switches'),
      ])
    }
    // Asking for Sender without its permission reads no sending settings.
    expect(
      await warmedKeys(WorkspaceEmailRoute, [PERMISSIONS.CHANGELOG_MANAGE], { tab: 'sender' })
    ).toEqual([key('settings', 'email-switches')])
  })

  it('GitHub: warms the connection status, and opens with channel_account.manage alone', async () => {
    // The status is read under channel_account.manage, so the page's own
    // permission is enough (a Support lead has it without settings.manage).
    const withOwn = await warmedKeys(GitHubRoute, [PERMISSIONS.CHANNEL_ACCOUNT_MANAGE])
    expect(withOwn).toContain(key('settings', 'github-channel-status'))

    // Without it the page does not open, so nothing is read.
    await expect(warmedKeys(GitHubRoute, [PERMISSIONS.SETTINGS_MANAGE])).rejects.toMatchObject({
      options: { search: { error: 'not_team_member' } },
    })
  })

  it('GitHub: the warmed status stays fresh for its row', () => {
    const client = new QueryClient({ defaultOptions: { queries: { staleTime: 30_000 } } })
    const { staleTime } = client.defaultQueryOptions(githubChannelStatusQuery())
    expect(staleTime).toBe(30_000)
  })
})
