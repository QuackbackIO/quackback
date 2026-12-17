/**
 * CLI: create a workflow through the app's own service (graph validated the
 * way the builder's save validates it), optionally publish it, and print
 * `{ id }` (TypeID).
 *
 * Usage: bun create-support-workflow.ts '<json WorkflowInput & { live?: boolean }>'
 *        bun create-support-workflow.ts --status <workflowId> <draft|live|paused>
 *        bun create-support-workflow.ts --delete <workflowId>
 */
import {
  createWorkflow,
  setWorkflowStatus,
  softDeleteWorkflow,
} from '@/lib/server/domains/workflows/workflow.service'
import { workflowGraphSchema } from '@/lib/server/domains/workflows/workflow.schemas'
import type { WorkflowId } from '@quackback/ids'

try {
  const args = process.argv.slice(2)
  if (args[0] === '--status') {
    await setWorkflowStatus(args[1] as WorkflowId, args[2] as 'draft' | 'live' | 'paused')
    process.stdout.write(JSON.stringify({ id: args[1] }))
  } else if (args[0] === '--delete') {
    await softDeleteWorkflow(args[1] as WorkflowId)
    process.stdout.write(JSON.stringify({ id: args[1] }))
  } else {
    const input = JSON.parse(args[0] ?? '{}')
    const { live, ...rest } = input
    if (rest.graph) workflowGraphSchema.parse(rest.graph)
    const row = await createWorkflow(rest)
    if (live) await setWorkflowStatus(row.id, 'live')
    process.stdout.write(JSON.stringify({ id: row.id }))
  }
  process.exit(0)
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err))
  process.exit(1)
}
