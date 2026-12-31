/**
 * Status workflows, end to end: a workflow on "Monitor went down" for one
 * real checked monitor, checked by the prober on the monitor fake target,
 * posting to a Slack channel the provider fake answers.
 *
 * Journeys: STA-W-01, STA-W-02.
 *
 * The channel is this test's own and is mapped to no event, so the only
 * message in it is the workflow's: the step itself is the authority to send.
 * The workflow names this test's monitor, so other tests' outages never run it.
 */
import type { APIRequestContext } from '@playwright/test'
import { toUuid } from '@quackback/ids'
import { test, expect } from '../../support/fixtures'
import { callServerFn, personApi } from '../../support/server-fns'
import { supportDb } from '../../support/db'
import { waitForWorkflowDispatch } from '../../support/sla-csat'
import { monitorTarget } from '../../support/monitor-target-client'
import { connectIntegration, fakeProvider } from '../../support/fake-provider-client'
import {
  createMonitor,
  runEscalation,
  deleteMadeMonitors,
  waitForOpenDowntime,
  waitForState,
} from '../../product/monitors'
import {
  deleteMadeIncidents,
  downtimeRow,
  must,
  openAdmin,
  publicSnapshot,
} from '../../product/status'

// A monitor needs a few checks to go Up, then Down: allow two minutes.
test.describe.configure({ timeout: 120_000 })

let admin: APIRequestContext

test.beforeEach(async ({ playwright }) => {
  admin = await personApi(playwright, 'admin')
})
test.afterEach(async () => {
  await deleteMadeMonitors(admin)
  await deleteMadeIncidents(admin)
  await admin.dispose()
})

test(
  'STA-W-01 a workflow on "Monitor went down" posts the outage to a chat channel',
  { tag: '@core' },
  async ({ request, marker }) => {
    const { integrationId } = await connectIntegration(request, { type: 'slack' })
    const channelId = `C${marker
      .replace(/[^a-z0-9]/gi, '')
      .toUpperCase()
      .slice(-20)}`
    const m = await createMonitor(admin, marker)

    const created = await callServerFn<{ id: string }>(admin, 'createWorkflowFn', {
      name: `${marker} outage to chat`,
      class: 'background',
      triggerType: 'status.monitor_down',
      triggerSettings: { status: { monitorIds: [m.id] } },
      graph: {
        nodes: [
          { id: 't', type: 'trigger' },
          {
            id: 'chat',
            type: 'action',
            action: { type: 'post_to_chat', integrationId, channelId },
          },
        ],
        edges: [{ from: 't', to: 'chat' }],
      },
    })
    expect(created.ok, created.error.slice(0, 300)).toBe(true)
    const workflowId = created.data.id
    try {
      const live = await callServerFn(admin, 'setWorkflowStatusFn', {
        id: workflowId,
        status: 'live',
      })
      expect(live.ok, live.error.slice(0, 300)).toBe(true)

      await waitForState(admin, m.id, 'up')
      await monitorTarget.script(m.key, { status: 503 })
      await waitForOpenDowntime(m.id)

      // One Down alert in the workflow's channel, for this monitor. Channels
      // other tests map to Down alerts hear this monitor too: read only ours.
      const [message] = await fakeProvider.waitForRequests({
        contains: channelId,
        host: 'slack.com',
      })
      expect(message.path).toBe('/api/chat.postMessage')
      const sent = message.json as { channel: string; text: string }
      expect(sent.channel).toBe(channelId)
      expect(sent.text).toContain(`Down: ${m.friendlyName}`)

      // The run is recorded with no conversation.
      const runs = () => supportDb()<{ conversation_id: string | null; state: string }[]>`
        SELECT conversation_id, state FROM workflow_runs
        WHERE workflow_id = ${toUuid(workflowId as `workflow_${string}`)}`
      await expect.poll(runs).toEqual([{ conversation_id: null, state: 'done' }])

      // Still one message: the Down is told once, and nothing else is mapped here.
      await new Promise((resolve) => setTimeout(resolve, 2_000))
      expect(await fakeProvider.requests({ contains: channelId, host: 'slack.com' })).toHaveLength(
        1
      )
    } finally {
      await callServerFn(admin, 'deleteWorkflowFn', { id: workflowId })
    }
  }
)

test(
  'STA-W-02 a workflow snoozes a monitor incident until the new posting time',
  { tag: '@core' },
  async ({ request, marker, asPerson, page }) => {
    const monitor = await createMonitor(admin, marker)
    const { id } = await must<{ id: string }>(admin, 'createWorkflowFn', {
      name: `${marker} defer posting`,
      class: 'background',
      triggerType: 'status.monitor_down',
      triggerSettings: { status: { monitorIds: [monitor.id] } },
      graph: {
        nodes: [
          { id: 'start', type: 'trigger' },
          { id: 'hold', type: 'action', action: { type: 'snooze_status_incident', minutes: 45 } },
        ],
        edges: [{ from: 'start', to: 'hold' }],
      },
    })
    try {
      await must(admin, 'setWorkflowStatusFn', { id, status: 'live' })
      await waitForState(admin, monitor.id, 'up')
      await monitorTarget.script(monitor.key, { status: 503 })
      const down = await waitForOpenDowntime(monitor.id)
      await waitForWorkflowDispatch(down.id, 'status.monitor_down')
      const runs = await supportDb()<{ state: string; started_at: Date; ended_at: Date }[]>`
        SELECT state, started_at, ended_at FROM workflow_runs
        WHERE workflow_id = ${toUuid(id as `workflow_${string}`)}`
      expect(runs).toMatchObject([{ state: 'done' }])
      const row = await downtimeRow(down.id)
      expect(row.snoozed_until).not.toBeNull()
      const until = row.snoozed_until!
      expect(row).toMatchObject({ state: 'not_posted', post_at: until, snoozed_by: null })
      const snoozedAt = until.getTime() - 45 * 60_000
      expect(snoozedAt).toBeGreaterThanOrEqual(runs[0].started_at.getTime())
      expect(snoozedAt).toBeLessThanOrEqual(runs[0].ended_at.getTime())
      const ui = await asPerson('admin')
      await openAdmin(ui, `/admin/status/incidents/${down.id}`)
      await expect(ui.getByText(/^Snoozed until /)).toBeVisible()

      const title = `${monitor.publicName} is down`
      expect(await runEscalation(request, down.id, new Date(until.getTime() - 1))).toBe('skipped')
      expect((await downtimeRow(down.id)).incident_id).toBeNull()
      expect(
        (await publicSnapshot(request)).activeIncidents.filter((i) => i.title === title)
      ).toEqual([])
      expect(await runEscalation(request, down.id, until)).toBe('posted')
      expect(
        (await publicSnapshot(request)).activeIncidents.filter((i) => i.title === title)
      ).toHaveLength(1)
      await page.goto('/status')
      await expect(page.getByText(title, { exact: true })).toBeVisible()
    } finally {
      await must(admin, 'deleteWorkflowFn', { id })
    }
  }
)
