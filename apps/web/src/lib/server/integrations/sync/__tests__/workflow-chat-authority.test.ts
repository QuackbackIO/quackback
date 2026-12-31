/**
 * A status workflow's chat step is the authority for its own delivery, read
 * again when the delivery runs: the workflow must still be live and still
 * hold that step for the same app and channel. Anything else cancels it
 * (unless a channel mapping also sends the event there).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const getWorkflow = vi.hoisted(() => vi.fn())
vi.mock('@/lib/server/domains/workflows/workflow.service', () => ({ getWorkflow }))

import { workflowChatStepAllows } from '../hooks'

const AUTHORITY = { workflowId: 'workflow_1', nodeId: 'chat' }

function workflow(status: string, action: Record<string, unknown> | null, nodeId = 'chat') {
  return {
    id: 'workflow_1',
    status,
    graph: {
      nodes: [
        { id: 't', type: 'trigger' },
        ...(action ? [{ id: nodeId, type: 'action', action }] : []),
      ],
      edges: [],
    },
  }
}

const STEP = { type: 'post_to_chat', integrationId: 'integration_1', channelId: 'C0ACME' }

beforeEach(() => getWorkflow.mockReset())

describe('workflowChatStepAllows', () => {
  it('allows the live workflow that still holds the step for this app and channel', async () => {
    getWorkflow.mockResolvedValue(workflow('live', STEP))
    expect(await workflowChatStepAllows(AUTHORITY, 'integration_1', 'C0ACME')).toBe(true)
  })

  it.each([
    ['the workflow is paused', workflow('paused', STEP), 'integration_1', 'C0ACME'],
    ['the workflow is gone', null, 'integration_1', 'C0ACME'],
    ['the step was removed', workflow('live', null), 'integration_1', 'C0ACME'],
    ['the step moved to another node', workflow('live', STEP, 'other'), 'integration_1', 'C0ACME'],
    ['the step names another channel', workflow('live', STEP), 'integration_1', 'C0OTHER'],
    ['the step names another app', workflow('live', STEP), 'integration_2', 'C0ACME'],
    [
      'the step is no longer a chat step',
      workflow('live', { type: 'notify_team', principalIds: [] }),
      'integration_1',
      'C0ACME',
    ],
  ])('refuses when %s', async (_why, stored, integrationId, channel) => {
    getWorkflow.mockResolvedValue(stored)
    expect(await workflowChatStepAllows(AUTHORITY, integrationId, channel)).toBe(false)
  })
})
