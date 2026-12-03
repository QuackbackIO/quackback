/**
 * The chat hooks post a status event only with a notice from the public
 * status page, and post nothing (successfully) without one, rather than
 * falling back to a generic "Event: <type>" message.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { IntegrationHook } from '@/lib/server/integrations/sync/outcomes'
import type { EventData } from '@/lib/server/events/types'
import { INCIDENT_URL, NOTICE, statusEvent } from './status-notice-fixtures'

const mocks = vi.hoisted(() => ({
  loadStatusNotice: vi.fn(),
  postMessage: vi.fn(),
  integrationFetch: vi.fn(),
  safeFetch: vi.fn(),
}))

vi.mock('../status-notice', () => ({ loadStatusNotice: mocks.loadStatusNotice }))
vi.mock('../support-alerts', () => ({ supportAlertHold: vi.fn().mockResolvedValue(null) }))
vi.mock('@slack/web-api', () => ({
  WebClient: class {
    chat = { postMessage: mocks.postMessage }
    conversations = { join: vi.fn() }
  },
}))
vi.mock('@/lib/server/integrations/sync/transport', () => ({
  integrationFetch: mocks.integrationFetch,
  recordDeliveryOutcome: vi.fn(),
}))
vi.mock('@/lib/server/content/ssrf-guard', () => ({ safeFetch: mocks.safeFetch }))

const { slackHook } = await import('@/integrations/slack/server/hook')
const { discordHook } = await import('@/integrations/discord/server/hook')
const { teamsHook } = await import('@/integrations/teams/server/hook')
const { ntfyHook } = await import('@/integrations/ntfy/server/hook')

const rootUrl = 'https://acme.example.com'

const HOOKS: {
  name: string
  hook: IntegrationHook
  target: Record<string, unknown>
  config: Record<string, unknown>
  sent: () => unknown[][]
}[] = [
  {
    name: 'Slack',
    hook: slackHook,
    target: { channelId: 'C1' },
    config: { accessToken: 'xoxb-test', rootUrl, integrationId: 'integration_1' },
    sent: () => mocks.postMessage.mock.calls,
  },
  {
    name: 'Discord',
    hook: discordHook,
    target: { channelId: '123' },
    config: { accessToken: 'bot', rootUrl, integrationId: 'integration_1' },
    sent: () => mocks.integrationFetch.mock.calls,
  },
  {
    name: 'Teams',
    hook: teamsHook,
    target: { channelId: 'channel_1' },
    config: { accessToken: 'token', rootUrl, teamId: 'team_1' },
    sent: () => mocks.integrationFetch.mock.calls,
  },
  {
    name: 'ntfy',
    hook: ntfyHook,
    target: { channelId: 'https://ntfy.example.com/alerts' },
    config: { accessToken: '', rootUrl },
    sent: () => mocks.safeFetch.mock.calls,
  },
]

beforeEach(() => {
  vi.clearAllMocks()
  mocks.postMessage.mockResolvedValue({ ok: true, ts: '1.0' })
  const ok = { ok: true, status: 200, json: async () => ({ id: 'm1' }) }
  mocks.integrationFetch.mockResolvedValue(ok)
  mocks.safeFetch.mockResolvedValue(ok)
})

describe.each(HOOKS)('$name hook on a status event', ({ hook, target, config, sent }) => {
  it('posts nothing when the public page does not show it', async () => {
    mocks.loadStatusNotice.mockResolvedValue(null)
    const outcome = await hook.run(statusEvent('status.incident_created'), target, config)
    expect(outcome.state).toBe('succeeded')
    expect(sent()).toHaveLength(0)
  })

  it('posts the notice, linking the public incident page', async () => {
    mocks.loadStatusNotice.mockResolvedValue(NOTICE)
    const outcome = await hook.run(statusEvent('status.incident_created'), target, config)
    expect(outcome.state).toBe('succeeded')
    expect(sent()).toHaveLength(1)
    expect(JSON.stringify(sent()[0])).toContain(INCIDENT_URL)
  })
})

describe('a hook on any other event', () => {
  it('never reads a status notice', async () => {
    await ntfyHook.run(
      {
        ...statusEvent('post.created'),
        data: { post: { id: 'p', title: 'T', boardId: 'board_1', boardSlug: 'b' } },
      } as EventData,
      { channelId: 'https://ntfy.example.com/alerts' },
      { accessToken: '', rootUrl }
    )
    expect(mocks.loadStatusNotice).not.toHaveBeenCalled()
  })
})
