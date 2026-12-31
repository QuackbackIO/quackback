import { z } from 'zod'

/** Status values are the tracker's exact names. Stable ids let us highlight the
 * rejected row even when a single tracker state appears on several boards. */
export const statusRuleSchema = z.object({
  id: z.string().min(1),
  postStatusId: z.string().min(1),
  externalStatus: z.string().min(1),
  direction: z.enum(['both', 'to_remote', 'from_remote']),
  boardId: z.string().min(1).nullable(),
  notify: z.boolean(),
})

export type StatusRule = z.infer<typeof statusRuleSchema>

function stringEntries(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return []
  return Object.entries(value).filter(
    (item): item is [string, string] => !!item[0] && typeof item[1] === 'string' && !!item[1]
  )
}

/** A read-only conversion, shared by the editor and both delivery paths. The
 * client assigns real UUIDs to legacy rows only on first explicit save. */
export function normaliseStatusRules(config: Record<string, unknown>): StatusRule[] {
  if (Object.hasOwn(config, 'statusRules')) {
    const parsed = z.array(statusRuleSchema).safeParse(config.statusRules)
    return parsed.success ? parsed.data : []
  }
  const outgoing = new Map(stringEntries(config.pushStatusMappings))
  const rules: StatusRule[] = []
  for (const [externalStatus, postStatusId] of stringEntries(config.statusMappings)) {
    const both = outgoing.get(postStatusId) === externalStatus
    if (both) outgoing.delete(postStatusId)
    rules.push({
      id: 'legacy:in:' + externalStatus,
      externalStatus,
      postStatusId,
      direction: both ? 'both' : 'from_remote',
      boardId: null,
      notify: true,
    })
  }
  for (const [postStatusId, externalStatus] of outgoing) {
    rules.push({
      id: 'legacy:out:' + postStatusId,
      externalStatus,
      postStatusId,
      direction: 'to_remote',
      boardId: null,
      notify: true,
    })
  }
  return rules
}
