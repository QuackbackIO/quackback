import { expect } from '@playwright/test'
import { createId, toUuid } from '@quackback/ids'
import type { WorkflowSpec } from './automation'
import { pollFor, supportDb } from './db'

export function incidentRule(
  componentId: string,
  actions: Record<string, unknown>[],
  triggerType = 'status.incident_posted'
): WorkflowSpec {
  return {
    name: 'Incident response ' + componentId,
    live: true,
    class: 'background',
    triggerType,
    triggerSettings: { status: { monitorIds: [componentId] } },
    graph: {
      nodes: [
        { id: 'trigger', type: 'trigger' },
        ...actions.map((action, i) => ({ id: 'step' + i, type: 'action', action })),
      ],
      edges: actions.map((_, i) => ({ from: i ? 'step' + (i - 1) : 'trigger', to: 'step' + i })),
    },
  }
}

export async function reasons(id: string) {
  return (
    await supportDb()`SELECT kind FROM workflow_run_events
    WHERE workflow_id=${toUuid(id)} ORDER BY at,id`
  ).map((row) => row.kind)
}

export async function replay(original: string) {
  // Redeliver the same business change under a fresh event ID. Its first
  // job's progress is unavailable when dispatch is reconstructed this way.
  const job = createId('job')
  const event = createId('event')
  const sql = supportDb()
  const queued =
    await sql`INSERT INTO job_queue(job_id,queue,workspace_key,dedupe_key,payload,max_attempts)
    SELECT ${job},queue,workspace_key,${'workflow-dispatch:' + event},
      jsonb_set(payload-'progress','{event,id}',to_jsonb(${event}::text)),max_attempts
      FROM job_queue WHERE job_id=${original} AND status='succeeded' RETURNING id`
  expect(queued).toHaveLength(1)
  await pollFor(
    'worker to process the replay',
    async () => {
      const [row] = await sql`SELECT id FROM job_queue WHERE job_id=${job} AND status='succeeded'`
      return row
    },
    { timeoutMs: 20000 }
  )
}
