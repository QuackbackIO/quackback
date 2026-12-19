import { toUuid } from '@quackback/ids'
import type { WorkflowSpec } from './automation'
import { supportDb } from './db'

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
