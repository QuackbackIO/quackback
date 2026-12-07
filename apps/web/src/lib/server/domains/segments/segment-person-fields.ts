/**
 * Which person details a dynamic segment's rules read.
 *
 * A write to a person's details names the fields it changed; a segment is
 * re-evaluated for that person only when one of its conditions reads one of
 * them. Activity counts and day-count rules read no person detail: they move
 * with time and activity, so the schedule keeps them current.
 */
import type { SegmentCondition, SegmentRuleAttribute, SegmentRules } from '@/lib/server/db'

/**
 * A person detail a segment condition can read.
 *
 * `company` is the person's company link (a company's own fields changing is
 * left to the schedule). `metadata_key:<key>` is one key of the person's
 * attributes.
 */
export type PersonField =
  | 'email'
  | 'email_verified'
  | 'name'
  | 'locale'
  | 'country'
  | 'signup_source'
  | 'principal_type'
  | 'company'
  | `metadata_key:${string}`
  | typeof EVERY_PERSON_FIELD

/**
 * The person is new to the segment audience (created, upgraded from
 * anonymous, or made a customer again): every segment with rules may now
 * match them, including activity and age rules.
 */
export const EVERY_PERSON_FIELD = '*'

const NONE: readonly PersonField[] = []

/** Every rule attribute must be classified, so a new one cannot be missed. */
const FIELDS_READ: Record<SegmentRuleAttribute, (c: SegmentCondition) => readonly PersonField[]> = {
  email: () => ['email'],
  email_verified: () => ['email_verified'],
  name: () => ['name'],
  locale: () => ['locale'],
  country: () => ['country'],
  plan: () => ['metadata_key:plan'],
  metadata_key: (c) => (c.metadataKey ? [`metadata_key:${c.metadataKey}`] : NONE),
  signup_source: () => ['signup_source'],
  principal_type: () => ['principal_type'],
  company_plan: () => ['company'],
  company_mrr: () => ['company'],
  company_size: () => ['company'],
  company_industry: () => ['company'],
  company_attr: () => ['company'],
  created_at_days_ago: () => NONE,
  post_count: () => NONE,
  vote_count: () => NONE,
  comment_count: () => NONE,
  last_active_days_ago: () => NONE,
}

/**
 * True when stored rules have the shape the evaluator walks: an object whose
 * `conditions` is a list of objects that each name an attribute. Rules are
 * stored as JSON, so a row written outside the app can hold anything.
 */
export function isWellFormedRules(rules: unknown): rules is SegmentRules {
  if (typeof rules !== 'object' || rules === null) return false
  const { conditions } = rules as { conditions?: unknown }
  return (
    Array.isArray(conditions) &&
    conditions.every(
      (c) =>
        typeof c === 'object' &&
        c !== null &&
        typeof (c as { attribute?: unknown }).attribute === 'string'
    )
  )
}

/**
 * True when a condition of `rules` reads a field in `changed`. Rules of the
 * wrong shape read nothing.
 */
export function segmentReadsChangedField(
  rules: SegmentRules | null | undefined,
  changed: ReadonlySet<PersonField>
): boolean {
  if (!isWellFormedRules(rules) || rules.conditions.length === 0) return false
  if (changed.has(EVERY_PERSON_FIELD)) return true
  return rules.conditions.some((condition) =>
    // Own keys only: a stored attribute named `toString` is not a rule attribute.
    (Object.hasOwn(FIELDS_READ, condition.attribute)
      ? FIELDS_READ[condition.attribute](condition)
      : NONE
    ).some((field) => changed.has(field))
  )
}

function parseMetadata(stored: string | null | undefined): Record<string, unknown> {
  if (!stored) return {}
  try {
    const parsed: unknown = JSON.parse(stored)
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

/**
 * The metadata keys a merge of `updates` and `removals` into `stored` really
 * changes. A write that repeats what is stored changes nothing, so it costs
 * no re-evaluation.
 */
export function changedMetadataFields(
  stored: string | null | undefined,
  updates: Record<string, unknown>,
  removals: readonly string[]
): PersonField[] {
  const before = parseMetadata(stored)
  const removed = new Set(removals)
  const changed = new Set<string>()
  for (const [key, value] of Object.entries(updates)) {
    // The two merges disagree on a key both set and removed, so count it.
    if (removed.has(key) || JSON.stringify(before[key]) !== JSON.stringify(value)) changed.add(key)
  }
  for (const key of removed) {
    if (key in before) changed.add(key)
  }
  return [...changed].map((key) => `metadata_key:${key}` as const)
}
