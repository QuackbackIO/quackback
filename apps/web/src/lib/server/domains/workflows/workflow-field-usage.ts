/**
 * Which views and workflows use a custom field, and what archiving it does to
 * them. A field is named as everywhere in workflows: `workspace.<key>` or
 * `ticket_type.<typeId>.<key>`.
 *
 * Archiving pauses the live workflows that use the field, in the same
 * transaction, so the ordinary pause rules apply to their waiting runs.
 * Restoring never makes them live again. A view keeps its rule: the list query
 * matches nothing while the field is archived.
 */
import type { PrincipalId, TicketTypeId, WorkflowId } from '@quackback/ids'
import {
  and,
  asc,
  conversationAttributeDefinitions,
  conversationViews,
  db,
  eq,
  inArray,
  isNull,
  ne,
  ticketTypes,
  workflows,
  type Database,
  type Transaction,
  type Workflow,
} from '@/lib/server/db'
import { invalidatePlanLimits } from '@/lib/server/domains/plan-limits/plan-limits.cache'
import { parseFieldSort } from '@/lib/shared/conversation/field-sort'
import type { ArchivedField } from '@/lib/shared/conversation/views'
import { ValidationError, withRefusalValues } from '@/lib/shared/errors'
import { PERMISSIONS, type PermissionKey } from '@/lib/shared/permissions'
import { coerceTicketTypeId } from '@/lib/shared/tickets'
import { attributeFieldId, fieldTicketType, ticketFieldId } from '@/lib/shared/workflows/fields'
import type { WorkflowNode } from '@/lib/shared/workflows/graph'
import {
  collectAttributeKeysFromWorkflow,
  invalidateHasLiveWorkflowCache,
} from './workflow.service'

export interface PausedWorkflows {
  pausedWorkflowIds?: WorkflowId[]
}

type Definition = Pick<Workflow, 'graph' | 'triggerType' | 'triggerSettings'>

/** Every custom field a workflow reads or writes, on any step. */
export function workflowFields({ graph, triggerType, triggerSettings }: Definition): Set<string> {
  const keys = new Set<string>()
  const fields = new Set<string>()
  const add = (field: unknown) => {
    if (typeof field === 'string' && field) fields.add(field)
  }
  collectAttributeKeysFromWorkflow({ graph, triggerSettings }, keys)
  // Settings of another trigger stay in the bag but are never read.
  if (triggerType === 'date.reached') add(triggerSettings?.dateField)
  if (triggerType === 'ticket.updated') add(triggerSettings?.ticketField)
  const nodes = (graph as { nodes?: unknown } | null)?.nodes
  for (const node of (Array.isArray(nodes) ? nodes : []) as (WorkflowNode | null)[]) {
    if (node?.type === 'collect_data' || node?.type === 'collect_reply') keys.add(node.attributeKey)
    if (node?.type !== 'action') continue
    if (node.action?.type === 'set_attribute') keys.add(node.action.key)
    if (node.action?.type === 'set_field') {
      add(node.action.field)
      if (node.action.value?.kind === 'copy') add(node.action.value.field)
    }
  }
  for (const key of keys) if (key) fields.add(attributeFieldId(key))
  return fields
}

type StoredFilters = (typeof conversationViews.$inferSelect)['filters']

/** The fields a view filters by. */
export function viewRuleFields(filters: StoredFilters): string[] {
  return (filters.rules ?? []).flatMap((rule) => {
    const { field, key, ticketTypeId } = rule as Record<string, unknown>
    if (typeof key !== 'string') return []
    if (field === 'attribute') return [attributeFieldId(key)]
    return field === 'ticket_field' ? [ticketFieldId(String(ticketTypeId), key)] : []
  })
}

function viewFields(filters: StoredFilters): string[] {
  const sort = parseFieldSort((filters as { fieldSort?: unknown }).fieldSort)
  const fields = viewRuleFields(filters)
  if (sort)
    fields.push(
      sort.ticketTypeId ? ticketFieldId(sort.ticketTypeId, sort.key!) : attributeFieldId(sort.key!)
    )
  return fields
}

/**
 * The archived ones among `fields`. `lock` holds the definitions until the
 * transaction ends, ticket types first like a running Set field step. Names
 * are shown only to people who may read that registry; others get the key,
 * which the rule or step already shows them.
 */
export async function findArchivedFields(
  fields: Iterable<string>,
  permissions: readonly PermissionKey[] = [],
  { executor = db, lock = false }: { executor?: Pick<Database, 'select'>; lock?: boolean } = {}
): Promise<ArchivedField[]> {
  const keys = new Set<string>()
  const forms = new Map<TicketTypeId, Set<string>>()
  for (const field of fields) {
    if (field.startsWith('workspace.')) keys.add(field.slice('workspace.'.length))
    const typeId = coerceTicketTypeId(fieldTicketType(field))
    if (!typeId) continue
    const form = forms.get(typeId) ?? new Set()
    forms.set(typeId, form.add(field.slice(ticketFieldId(typeId, '').length)))
  }
  const archived: ArchivedField[] = []
  if (forms.size) {
    const query = executor
      .select({ id: ticketTypes.id, fields: ticketTypes.fields })
      .from(ticketTypes)
      .where(inArray(ticketTypes.id, [...forms.keys()]))
      .orderBy(asc(ticketTypes.id))
    const named = permissions.includes(PERMISSIONS.TICKET_VIEW)
    for (const type of await (lock ? query.for('share') : query)) {
      for (const { key, label, archivedAt } of type.fields) {
        if (archivedAt && forms.get(type.id)?.has(key))
          archived.push({ id: ticketFieldId(type.id, key), label: named ? label : key })
      }
    }
  }
  if (keys.size) {
    const attrs = conversationAttributeDefinitions
    const query = executor
      .select({ key: attrs.key, label: attrs.label, archivedAt: attrs.archivedAt })
      .from(attrs)
      .where(inArray(attrs.key, [...keys]))
      .orderBy(asc(attrs.id))
    const named = permissions.includes(PERMISSIONS.CONVERSATION_VIEW)
    for (const { key, label, archivedAt } of await (lock ? query.for('share') : query)) {
      if (archivedAt) archived.push({ id: attributeFieldId(key), label: named ? label : key })
    }
  }
  return archived
}

/** For each list of fields, the archived ones to show with it. */
export async function archivedFieldsOf(
  lists: Iterable<string>[],
  permissions?: readonly PermissionKey[]
): Promise<{ archivedFields?: ArchivedField[] }[]> {
  const used = lists.map((fields) => new Set(fields))
  const archived = await findArchivedFields(
    used.flatMap((fields) => [...fields]),
    permissions
  )
  return used.map((fields) => {
    const archivedFields = archived.filter((field) => fields.has(field.id))
    return archivedFields.length ? { archivedFields } : {}
  })
}

/**
 * Refuse to publish, or save while live, a workflow that uses an archived
 * field. The caller holds the workflow row. Holding the definitions too makes
 * an archive wait for this commit, and then see the workflow live.
 */
export async function assertFieldsActive(tx: Transaction, workflow: Workflow): Promise<void> {
  const [field] = await findArchivedFields(workflowFields(workflow), [], {
    executor: tx,
    lock: true,
  })
  if (field)
    throw withRefusalValues(
      new ValidationError(
        'WORKFLOW_FIELD_ARCHIVED',
        `The field '${field.label}' is archived. Restore it or choose another field.`
      ),
      { field: field.label }
    )
}

class UnlockedWorkflows extends Error {}

async function workflowsUsing(tx: Transaction, fields: string[], status: Workflow['status']) {
  if (!fields.length) return []
  const rows = await tx
    .select()
    .from(workflows)
    .where(and(eq(workflows.status, status), isNull(workflows.deletedAt)))
    .orderBy(asc(workflows.id))
  return rows
    .filter((row) => {
      const used = workflowFields(row)
      return fields.some((field) => used.has(field))
    })
    .map((row) => row.id)
}

/**
 * Run a write that may archive or restore fields, and pause the live workflows
 * that use an archived one. Publishing and starting a run lock the workflow
 * before its fields, so this must too. Which workflows those are is only known
 * once the field is held: if one was not locked first, undo the write, lock
 * it and start again.
 */
export async function archiveFields<T extends object>(
  write: (tx: Transaction) => Promise<{ row: T; archived: string[]; restored: string[] }>
): Promise<T & PausedWorkflows> {
  const locked = new Set<WorkflowId>()
  for (;;) {
    try {
      const { row, paused, stillPaused } = await db.transaction(async (tx) => {
        if (locked.size)
          await tx
            .select({ id: workflows.id })
            .from(workflows)
            .where(inArray(workflows.id, [...locked]))
            .orderBy(asc(workflows.id))
            .for('update')
        const { row, archived, restored } = await write(tx)
        const paused = await workflowsUsing(tx, archived, 'live')
        const missed = paused.filter((id) => !locked.has(id))
        if (missed.length) {
          missed.forEach((id) => locked.add(id))
          throw new UnlockedWorkflows()
        }
        const stillPaused = await workflowsUsing(tx, restored, 'paused')
        if (paused.length)
          await tx
            .update(workflows)
            .set({ status: 'paused', updatedAt: new Date() })
            .where(inArray(workflows.id, paused))
        return { row, paused, stillPaused }
      })
      if (paused.length) {
        invalidateHasLiveWorkflowCache()
        await invalidatePlanLimits()
      }
      const pausedWorkflowIds = [...new Set([...paused, ...stillPaused])]
      return pausedWorkflowIds.length ? { ...row, pausedWorkflowIds } : row
    } catch (error) {
      if (!(error instanceof UnlockedWorkflows)) throw error
    }
  }
}

export interface FieldUsage {
  views: string[]
  /** Private views of other people, or all when the viewer may not list views. */
  hiddenViews: number
  workflows: { name: string; live: boolean }[]
  hiddenWorkflows: number
  /** Workflows archiving will pause, listed or not. */
  live: number
}

/** What uses these fields, for the dialog shown before archiving them. */
export async function fieldUsage(
  fields: string[],
  viewer: { principalId: PrincipalId; permissions: readonly PermissionKey[] }
): Promise<FieldUsage> {
  const ids = new Set(fields)
  const [viewRows, workflowRows] = await Promise.all([
    db
      .select()
      .from(conversationViews)
      .where(isNull(conversationViews.deletedAt))
      .orderBy(asc(conversationViews.name)),
    db
      .select()
      .from(workflows)
      .where(isNull(workflows.deletedAt))
      .orderBy(asc(ne(workflows.status, 'live')), asc(workflows.name)),
  ])
  const views = viewRows.filter((view) => viewFields(view.filters).some((id) => ids.has(id)))
  const canListViews = viewer.permissions.includes(PERMISSIONS.CONVERSATION_VIEW)
  const shownViews = views.filter(
    (view) => canListViews && (view.isShared || view.createdByPrincipalId === viewer.principalId)
  )
  const using = workflowRows.filter((row) => [...workflowFields(row)].some((id) => ids.has(id)))
  // The permission the workflows page itself asks for.
  const shownWorkflows = viewer.permissions.includes(PERMISSIONS.ROUTING_MANAGE) ? using : []
  return {
    views: shownViews.map((view) => view.name),
    hiddenViews: views.length - shownViews.length,
    workflows: shownWorkflows.map((row) => ({ name: row.name, live: row.status === 'live' })),
    hiddenWorkflows: using.length - shownWorkflows.length,
    live: using.filter((row) => row.status === 'live').length,
  }
}
