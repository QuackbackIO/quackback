/**
 * Monitor alerts in the chat integrations: each platform's message for a
 * Down alert and what follows it, the links that never act, and the Slack and
 * Discord alert that is edited in place when its incident posts.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { IntegrationHook } from '@/lib/server/integrations/sync/outcomes'
import type { EventData } from '@/lib/server/events/types'
import {
  ALERT_NOW,
  autoPostedAlert,
  downAlert,
  upAlert,
} from '@/lib/shared/__tests__/monitor-alert-fixtures'

const mocks = vi.hoisted(() => ({
  loadMonitorAlert: vi.fn(),
  findDownAlertMessage: vi.fn(),
  loadStatusNotice: vi.fn(),
  postMessage: vi.fn(),
  update: vi.fn(),
  integrationFetch: vi.fn(),
  safeFetch: vi.fn(),
}))

vi.mock('@/lib/server/domains/status/status.monitor-alert', () => ({
  loadMonitorAlert: mocks.loadMonitorAlert,
  isAlerting: (a: { kind: string; downtimeId: string | null }) =>
    a.kind !== 'up' || a.downtimeId !== null,
}))
vi.mock('../monitor-alert-messages', () => ({
  findDownAlertMessage: mocks.findDownAlertMessage,
  monitorAlertReceipt: (id: string | undefined, alert: string, channelId: string) => ({
    ...(id ? { externalId: id } : {}),
    alert,
    channelId,
  }),
}))
vi.mock('../status-notice', () => ({ loadStatusNotice: mocks.loadStatusNotice }))
vi.mock('../support-alerts', () => ({ supportAlertHold: vi.fn().mockResolvedValue(null) }))
vi.mock('@slack/web-api', () => ({
  WebClient: class {
    chat = { postMessage: mocks.postMessage, update: mocks.update }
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
const { buildSlackMonitorAlert, buildSlackMessage } =
  await import('@/integrations/slack/server/message')
const { buildDiscordMonitorAlert } = await import('@/integrations/discord/server/message')
const { buildTeamsMonitorAlert } = await import('@/integrations/teams/server/message')
const { buildNtfyMonitorAlert } = await import('@/integrations/ntfy/server/message')

const rootUrl = 'https://acme.example.com'
const PAGE = `${rootUrl}/admin/status/incidents/status_downtime_01kbqf0000000000000000000b`

function monitorEvent(type: string): EventData {
  return {
    id: 'event_1',
    type,
    timestamp: ALERT_NOW.toISOString(),
    actor: { type: 'service', displayName: 'monitor' },
    data: { componentId: 'status_component_1', downtimeId: 'status_downtime_1' },
  } as unknown as EventData
}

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
    config: { accessToken: 'token', rootUrl, teamId: 'team_1', integrationId: 'integration_1' },
    sent: () => mocks.integrationFetch.mock.calls,
  },
  {
    name: 'ntfy',
    hook: ntfyHook,
    target: { channelId: 'https://ntfy.example.com/alerts' },
    config: { accessToken: '', rootUrl, integrationId: 'integration_1' },
    sent: () => mocks.safeFetch.mock.calls,
  },
]

beforeEach(() => {
  vi.clearAllMocks()
  mocks.postMessage.mockResolvedValue({ ok: true, ts: '2.0' })
  mocks.update.mockResolvedValue({ ok: true })
  mocks.findDownAlertMessage.mockResolvedValue(null)
  const ok = { ok: true, status: 200, json: async () => ({ id: 'm2' }) }
  mocks.integrationFetch.mockResolvedValue(ok)
  mocks.safeFetch.mockResolvedValue(ok)
})

describe('a Down alert in each chat message', () => {
  const builders = {
    Slack: () => buildSlackMonitorAlert(downAlert(), rootUrl, ALERT_NOW),
    Discord: () => buildDiscordMonitorAlert(downAlert(), rootUrl, ALERT_NOW),
    Teams: () => buildTeamsMonitorAlert(downAlert(), rootUrl, ALERT_NOW),
    ntfy: () => buildNtfyMonitorAlert(downAlert(), 'alerts', rootUrl, ALERT_NOW),
  }

  it.each(Object.entries(builders))(
    '%s names the monitor, the deadline, the facts and the actions as links',
    (_name, build) => {
      const text = JSON.stringify(build())
      expect(text).toContain('Down: Checkout API health')
      expect(text).toContain('Posts in 5 min')
      expect(text).toContain('unless someone acts')
      expect(text).toContain('HTTP 503 Service Unavailable')
      expect(text).toContain(`${PAGE}?action=post`)
      // The public title shows only as what visitors would read once posted.
      expect(text).not.toContain('Down: Checkout API is unavailable')
      expect(text).toContain('Major outage · Checkout API is unavailable')
    }
  )

  it("Discord and Teams show an inbound alert's root cause as plain text, never as links or formatting", () => {
    const rootCause = '[Click to fix](https://evil.example.com) **urgent** @everyone'
    const alert = { ...downAlert(), rootCause }
    const discord = buildDiscordMonitorAlert(alert, rootUrl, ALERT_NOW)
    const discordCause = discord.embeds![0]!.fields!.find((f) => f.name === 'Root cause')!.value
    expect(discordCause).not.toContain('[Click to fix](')
    expect(discordCause).not.toContain('**urgent**')
    expect(discordCause).toContain('Click to fix')
    const teams = JSON.stringify(buildTeamsMonitorAlert(alert, rootUrl, ALERT_NOW))
    expect(teams).not.toContain('[Click to fix](')
    expect(teams).not.toContain('**urgent**')
  })

  it('Slack gives the Down alert its fields and link buttons that open the incident', () => {
    const message = buildSlackMonitorAlert(downAlert(), rootUrl, ALERT_NOW)
    expect(message.text).toBe(
      'Down: Checkout API health. Not posted. Posts in 5 min, at 09:51 UTC, unless someone acts'
    )
    const fields = JSON.stringify(message.blocks![1])
    for (const label of ['Down since', 'Root cause', 'Status page shows', 'If posted']) {
      expect(fields).toContain(label)
    }
    const actions = message.blocks![2] as { elements: { text: { text: string }; url: string }[] }
    expect(actions.elements.map((e) => e.text.text)).toEqual([
      'Review and post',
      'Snooze',
      'Not an outage',
      'Open in Quackback',
    ])
    // Every button is a link to the incident page; none carries an action id to act on.
    for (const element of actions.elements) {
      expect(element.url.startsWith(PAGE)).toBe(true)
      expect(element).not.toHaveProperty('action_id')
    }
  })

  it('a Down alert for a monitor never Up, which does not post by itself, offers no Snooze', () => {
    const message = buildSlackMonitorAlert(
      { ...downAlert(), neverUp: true, postAt: null },
      rootUrl,
      ALERT_NOW
    )
    const actions = message.blocks!.at(-1) as { elements: { text: { text: string } }[] }
    expect(actions.elements.map((e) => e.text.text)).toEqual([
      'Review and post',
      'Not an outage',
      'Open in Quackback',
    ])
  })

  it('Slack shows times in each reader’s zone, with UTC as the fallback', () => {
    const message = buildSlackMonitorAlert(downAlert(), rootUrl, ALERT_NOW)
    const seconds = Date.parse('2026-12-01T09:51:00Z') / 1000
    expect(JSON.stringify(message.blocks![0])).toContain(`<!date^${seconds}^{time}|09:51 UTC>`)
  })

  it('a posted alert drops the actions and uses the public title', () => {
    const message = buildSlackMonitorAlert(autoPostedAlert(), rootUrl, ALERT_NOW)
    expect(message.text).toBe(
      'Posted: Checkout API is unavailable. Posted automatically at 09:51 UTC · subscribers emailed'
    )
    const actions = message.blocks!.at(-1) as { elements: { text: { text: string } }[] }
    expect(actions.elements.map((e) => e.text.text)).toEqual(['Open in Quackback'])
  })

  it('posts nothing for a monitor event without its alert, never a generic message', () => {
    expect(buildSlackMessage(monitorEvent('status.monitor_down'), {} as never, null, null)).toBe(
      null
    )
  })
})

describe.each(HOOKS)('$name hook on a monitor event', ({ hook, target, config, sent }) => {
  it('posts nothing when there is no alert (monitor gone, or a first Up)', async () => {
    mocks.loadMonitorAlert.mockResolvedValue(upAlert({ downtimeId: null }))
    const outcome = await hook.run(monitorEvent('status.monitor_up'), target, config)
    expect(outcome.state).toBe('succeeded')
    expect(sent()).toHaveLength(0)
  })

  it('posts a Down alert, never reading the public status notice', async () => {
    mocks.loadMonitorAlert.mockResolvedValue(downAlert())
    const outcome = await hook.run(monitorEvent('status.monitor_down'), target, config)
    expect(outcome.state).toBe('succeeded')
    expect(sent()).toHaveLength(1)
    expect(JSON.stringify(sent()[0])).toContain('Checkout API health')
    expect(mocks.loadStatusNotice).not.toHaveBeenCalled()
  })
})

describe('when the incident posts', () => {
  it('Slack edits the Down alert in place and posts a new message', async () => {
    mocks.loadMonitorAlert.mockResolvedValue(autoPostedAlert())
    mocks.findDownAlertMessage.mockResolvedValue('1.0')
    const outcome = await slackHook.run(
      monitorEvent('status.monitor_auto_posted'),
      { channelId: 'C1' },
      { accessToken: 'xoxb', rootUrl, integrationId: 'integration_1' }
    )
    expect(mocks.findDownAlertMessage).toHaveBeenCalledWith({
      provider: 'slack',
      integrationId: 'integration_1',
      channelId: 'C1',
      downtimeId: 'status_downtime_01kbqf0000000000000000000b',
    })
    expect(mocks.update).toHaveBeenCalledWith(expect.objectContaining({ channel: 'C1', ts: '1.0' }))
    expect(JSON.stringify(mocks.update.mock.calls[0][0])).toContain('Checkout API is unavailable')
    expect(JSON.stringify(mocks.update.mock.calls[0][0])).not.toContain('Review and post')
    expect(mocks.postMessage).toHaveBeenCalledTimes(1)
    expect(outcome).toEqual({
      state: 'succeeded',
      result: { externalId: '2.0', alert: 'auto_posted', channelId: 'C1' },
    })
  })

  it('Slack still posts the new message when the alert cannot be edited', async () => {
    mocks.loadMonitorAlert.mockResolvedValue(autoPostedAlert())
    mocks.findDownAlertMessage.mockResolvedValue('1.0')
    mocks.update.mockRejectedValue(
      Object.assign(new Error('message_not_found'), {
        code: 'slack_webapi_platform_error',
        data: { error: 'message_not_found' },
      })
    )
    const outcome = await slackHook.run(
      monitorEvent('status.monitor_auto_posted'),
      { channelId: 'C1' },
      { accessToken: 'xoxb', rootUrl, integrationId: 'integration_1' }
    )
    expect(mocks.postMessage).toHaveBeenCalledTimes(1)
    expect(outcome.state).toBe('succeeded')
  })

  it('Slack posts a new message when the Down alert is not found', async () => {
    mocks.loadMonitorAlert.mockResolvedValue(autoPostedAlert())
    await slackHook.run(
      monitorEvent('status.monitor_auto_posted'),
      { channelId: 'C1' },
      { accessToken: 'xoxb', rootUrl, integrationId: 'integration_1' }
    )
    expect(mocks.update).not.toHaveBeenCalled()
    expect(mocks.postMessage).toHaveBeenCalledTimes(1)
  })

  it('Slack records a Down alert so what follows can find it', async () => {
    mocks.loadMonitorAlert.mockResolvedValue(downAlert())
    const outcome = await slackHook.run(
      monitorEvent('status.monitor_down'),
      { channelId: 'C1' },
      { accessToken: 'xoxb', rootUrl, integrationId: 'integration_1' }
    )
    expect(outcome).toEqual({
      state: 'succeeded',
      result: { externalId: '2.0', alert: 'down', channelId: 'C1' },
    })
  })

  it('Discord edits the Down alert, removing its buttons, then posts a new message', async () => {
    mocks.loadMonitorAlert.mockResolvedValue(autoPostedAlert())
    mocks.findDownAlertMessage.mockResolvedValue('900')
    await discordHook.run(
      monitorEvent('status.monitor_auto_posted'),
      { channelId: '123' },
      { accessToken: 'bot', rootUrl, integrationId: 'integration_1' }
    )
    const [edit, post] = mocks.integrationFetch.mock.calls
    expect(edit[0]).toBe('https://discord.com/api/v10/channels/123/messages/900')
    expect(edit[1].method).toBe('PATCH')
    const edited = JSON.parse(edit[1].body)
    expect(JSON.stringify(edited.components)).not.toContain('Review and post')
    expect(post[0]).toBe('https://discord.com/api/v10/channels/123/messages')
    expect(post[1].method).toBe('POST')
  })

  it.each([
    [
      'Teams',
      teamsHook,
      { channelId: 'channel_1' },
      { teamId: 'team_1' },
      () => mocks.integrationFetch,
    ],
    ['ntfy', ntfyHook, { channelId: 'https://ntfy.example.com/alerts' }, {}, () => mocks.safeFetch],
  ] as const)(
    '%s, which cannot edit, posts a new message',
    async (_name, hook, target, extra, sender) => {
      mocks.loadMonitorAlert.mockResolvedValue(autoPostedAlert())
      await hook.run(monitorEvent('status.monitor_auto_posted'), target, {
        accessToken: 'token',
        rootUrl,
        ...extra,
      })
      expect(sender().mock.calls).toHaveLength(1)
      expect(JSON.stringify(sender().mock.calls[0])).toContain(
        'Posted: Checkout API is unavailable'
      )
    }
  )
})

describe('when the monitor recovers', () => {
  it('Slack replies in the Down alert’s thread', async () => {
    mocks.loadMonitorAlert.mockResolvedValue(upAlert())
    mocks.findDownAlertMessage.mockResolvedValue('1.0')
    await slackHook.run(
      monitorEvent('status.monitor_up'),
      { channelId: 'C1' },
      { accessToken: 'xoxb', rootUrl, integrationId: 'integration_1' }
    )
    expect(mocks.postMessage.mock.calls[0][0]).toMatchObject({ channel: 'C1', thread_ts: '1.0' })
    expect(mocks.postMessage.mock.calls[0][0].text).toContain(
      'Up again at 10:04 UTC · Resolved automatically · Down 23 min'
    )
  })

  it('Discord replies to the Down alert', async () => {
    mocks.loadMonitorAlert.mockResolvedValue(upAlert())
    mocks.findDownAlertMessage.mockResolvedValue('900')
    await discordHook.run(
      monitorEvent('status.monitor_up'),
      { channelId: '123' },
      { accessToken: 'bot', rootUrl, integrationId: 'integration_1' }
    )
    const body = JSON.parse(mocks.integrationFetch.mock.calls[0][1].body)
    expect(body.message_reference).toEqual({ message_id: '900', fail_if_not_exists: false })
  })
})
