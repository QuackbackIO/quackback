/** A workflow as the settings pages and the API read it. */
import type { Workflow, WorkflowClass, WorkflowStatus } from '@/lib/server/db'
import type { ArchivedField } from '@/lib/shared/conversation/views'
import type { TemplateIssue } from './workflow-publication'

// createServerFn constrains returns to serializable types, so the jsonb fields
// are typed as JSON (not Record<string, unknown> — `unknown` isn't provably
// serializable). The stored jsonb is JSON at runtime, so the cast is safe.
type JsonValue = string | number | boolean | null | JsonValue[] | { [k: string]: JsonValue }
type JsonObject = { [k: string]: JsonValue }

export interface WorkflowDTO {
  id: string
  name: string
  class: WorkflowClass
  status: WorkflowStatus
  sortOrder: number
  triggerType: string
  triggerSettings: JsonObject
  graph: JsonObject
  missingAssignmentIds?: string[]
  /** Archived fields it uses: why it was paused, and what blocks going live. */
  archivedFields?: ArchivedField[]
  officeTimezone?: string
  resumeWarning?: TemplateIssue
  createdBy: string | null
  createdAt: string
  updatedAt: string
  deletedAt: string | null
}

export function serializeWorkflow(w: Workflow): WorkflowDTO {
  return {
    id: w.id,
    name: w.name,
    class: w.class,
    status: w.status,
    sortOrder: w.sortOrder,
    triggerType: w.triggerType,
    triggerSettings: w.triggerSettings as JsonObject,
    graph: w.graph as JsonObject,
    createdBy: w.createdBy,
    createdAt: w.createdAt.toISOString(),
    updatedAt: w.updatedAt.toISOString(),
    deletedAt: w.deletedAt ? w.deletedAt.toISOString() : null,
  }
}
