/**
 * Status workflows, end to end: a workflow on "Monitor went down" for one
 * real checked monitor, checked by the prober on the monitor fake target,
 * posting to a Slack channel the provider fake answers.
 *
 * Journeys: STA-W-01.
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
import { monitorTarget } from '../../support/monitor-target-client'
import { connectIntegration, fakeProvider } from '../../support/fake-provider-client'
import {
  createMonitor,
  deleteMadeMonitors,
  waitForOpenDowntime,
  waitForState,
} from '../../product/monitors'
import { deleteMadeIncidents } from '../../product/status'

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
