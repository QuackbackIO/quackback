import type { Workflow, WorkflowClass } from '@/lib/server/db'
export interface RunnableWorkflowDTO {
  id: string
  name: string
  class: WorkflowClass
  triggerType: string
}

// A status workflow has no conversation to run on, so it is never offered.
// The prefix check stands in for workflowSubject here: this helper ships in
// the client stub, and the trigger catalogue it would pull in does not need to.
export const runnableFilter = (w: Workflow): boolean =>
  w.status === 'live' && !w.triggerType.startsWith('status.')

/** The live workflows among `all`, as the manual-run picker lists them. */
export function toRunnableWorkflows(all: Workflow[]): RunnableWorkflowDTO[] {
  return all.filter(runnableFilter).map((w) => ({
    id: w.id,
    name: w.name,
    class: w.class,
    triggerType: w.triggerType,
  }))
}
