import { db, eq, and, inArray, isNull, sql, segments, userSegments } from '@/lib/server/db'
import type { SegmentId, PrincipalId } from '@quackback/ids'
import { fromUuid, toUuid } from '@quackback/ids'
import { NotFoundError, ValidationError } from '@/lib/shared/errors'
import type { EvaluationFailure, EvaluationResult } from './segment.types'
import type { SegmentRules, SegmentCondition } from '@/lib/server/db'
import { getSegment } from './segment.service'
import { segmentSyncLockKey } from './segment-sync-lock'
import { forgetRequestSegmentIds } from '@/lib/server/auth/request-session'
import { logger } from '@/lib/server/logger'

const log = logger.child({ component: 'segment-evaluation' })

/** SQL comparison operators for rule conditions */
const OPERATOR_SQL: Record<string, string> = {
  eq: '=',
  neq: '!=',
  lt: '<',
  lte: '<=',
  gt: '>',
  gte: '>=',
}

/**
 * Activity count subquery for post_count, vote_count, comment_count. Votes
 * are hard-deleted; posts and comments count only while not soft-deleted.
 */
function activityCountSql(
  table: 'posts' | 'post_votes' | 'post_comments',
  hasSoftDelete: boolean
): ReturnType<typeof sql> {
  const whereClause = hasSoftDelete
    ? sql.raw(`WHERE ${table}.principal_id = p.id AND ${table}.deleted_at IS NULL`)
    : sql.raw(`WHERE ${table}.principal_id = p.id`)
  return sql`(SELECT COUNT(*)::int FROM ${sql.raw(table)} ${whereClause})`
}

/** Apply string operators (contains, starts_with, ends_with) to a SQL expression */
function stringOperatorSql(
  field: ReturnType<typeof sql>,
  operator: string,
  value: string | number | boolean | (string | number)[] | undefined
): ReturnType<typeof sql> | null {
  const str = String(value)
  if (operator === 'contains') return sql`${field} ILIKE ${'%' + str + '%'}`
  if (operator === 'starts_with') return sql`${field} ILIKE ${str + '%'}`
  if (operator === 'ends_with') return sql`${field} ILIKE ${'%' + str}`
  return null
}

/**
 * Build a condition over a nullable company text column (`co.` alias — see the
 * LEFT JOIN in resolveMatchingPrincipals). Semantics mirror the locale/country
 * built-ins: neq is NULL-safe (a person with no company, or a company without
 * the field, satisfies "is not X"), and is_set / is_not_set test presence.
 */
function companyTextConditionSql(
  columnName: string,
  operator: string,
  value: string | number | boolean | (string | number)[] | undefined
): ReturnType<typeof sql> | null {
  const field = sql.raw(`co.${columnName}`)
  if (operator === 'is_set') return sql`${field} IS NOT NULL`
  if (operator === 'is_not_set') return sql`${field} IS NULL`
  if (operator === 'in') {
    const values = Array.isArray(value) ? value : []
    if (values.length === 0) return null
    const placeholders = sql.join(
      values.map((v) => sql`${String(v)}`),
      sql`, `
    )
    return sql`${field} IN (${placeholders})`
  }
  const strResult = stringOperatorSql(field, operator, value)
  if (strResult) return strResult
  const sqlOp = OPERATOR_SQL[operator]
  if (!sqlOp) return null
  if (operator === 'neq') {
    return sql`(${field} IS NULL OR ${field} != ${String(value)})`
  }
  return sql`${field} ${sql.raw(sqlOp)} ${String(value)}`
}

/**
 * Build a SQL condition fragment for a single rule condition.
 * Returns a SQL template or null if the condition is unsupported.
 */
function buildConditionSql(condition: SegmentCondition): ReturnType<typeof sql> | null {
  const { attribute, operator, value } = condition

  // Company predicates (§K3), resolved through the `co` LEFT JOIN
  // (principal.company_id -> companies). Handled up front because each helper
  // covers the full operator set including presence and 'in'.
  if (
    attribute === 'company_plan' ||
    attribute === 'company_size' ||
    attribute === 'company_industry'
  ) {
    const column = {
      company_plan: 'plan',
      company_size: 'size',
      company_industry: 'industry',
    }[attribute]
    return companyTextConditionSql(column, operator, value)
  }

  if (attribute === 'company_mrr') {
    // The rule speaks whole currency units (what the directory shows);
    // the column stores minor units.
    if (operator === 'is_set') return sql`co.mrr_cents IS NOT NULL`
    if (operator === 'is_not_set') return sql`co.mrr_cents IS NULL`
    const sqlOp = OPERATOR_SQL[operator]
    if (!sqlOp) return null
    return sql`(co.mrr_cents / 100.0) ${sql.raw(sqlOp)} ${Number(value)}`
  }

  if (attribute === 'company_attr') {
    const key = condition.metadataKey
    if (!key) return null
    const field = sql`(co.custom_attributes::jsonb->>${key})`
    if (operator === 'is_set') return sql`${field} IS NOT NULL`
    if (operator === 'is_not_set') return sql`${field} IS NULL`
    if (operator === 'in') {
      const values = Array.isArray(value) ? value : []
      if (values.length === 0) return null
      const placeholders = sql.join(
        values.map((v) => sql`${String(v)}`),
        sql`, `
      )
      return sql`${field} IN (${placeholders})`
    }
    const strResult = stringOperatorSql(field, operator, value)
    if (strResult) return strResult
    const sqlOp = OPERATOR_SQL[operator]
    if (!sqlOp) return null
    if (typeof value === 'number') {
      return sql`${field}::numeric ${sql.raw(sqlOp)} ${value}`
    }
    return sql`${field} ${sql.raw(sqlOp)} ${String(value)}`
  }

  // Handle is_set / is_not_set
  if (operator === 'is_set' || operator === 'is_not_set') {
    const isSet = operator === 'is_set'
    switch (attribute) {
      case 'email':
        return isSet ? sql`u.email IS NOT NULL` : sql`u.email IS NULL`
      case 'email_verified':
        return isSet ? sql`u.email_verified = true` : sql`u.email_verified = false`
      case 'plan':
        return isSet
          ? sql`(u.metadata::jsonb->>'plan') IS NOT NULL`
          : sql`(u.metadata::jsonb->>'plan') IS NULL`
      case 'metadata_key': {
        const key = condition.metadataKey
        if (!key) return null
        return isSet
          ? sql`(u.metadata::jsonb->>${key}) IS NOT NULL`
          : sql`(u.metadata::jsonb->>${key}) IS NULL`
      }
      case 'post_count':
        return sql`${activityCountSql('posts', true)} ${sql.raw(isSet ? '> 0' : '= 0')}`
      case 'vote_count':
        return sql`${activityCountSql('post_votes', false)} ${sql.raw(isSet ? '> 0' : '= 0')}`
      case 'comment_count':
        return sql`${activityCountSql('post_comments', true)} ${sql.raw(isSet ? '> 0' : '= 0')}`
      // name is NOT NULL — is_set is always true, is_not_set is never true
      case 'name':
        return isSet ? sql`TRUE` : sql`FALSE`
      case 'locale':
        return isSet ? sql`u.locale IS NOT NULL` : sql`u.locale IS NULL`
      case 'country':
        return isSet ? sql`u.country IS NOT NULL` : sql`u.country IS NULL`
      case 'last_active_days_ago':
        return isSet
          ? sql`EXISTS (SELECT 1 FROM session s WHERE s.user_id = u.id)`
          : sql`NOT EXISTS (SELECT 1 FROM session s WHERE s.user_id = u.id)`
      // signup_source falls back to 'email' for users with no account row,
      // so it's always set — mirror principal_type / name semantics.
      case 'signup_source':
        return isSet ? sql`TRUE` : sql`FALSE`
      // principal.type is always set — is_set is always true, is_not_set is never true
      case 'principal_type':
        return isSet ? sql`TRUE` : sql`FALSE`
      default:
        return null
    }
  }

  // Handle 'in' operator — value must be an array
  if (operator === 'in') {
    const values = Array.isArray(value) ? value : []
    if (values.length === 0) return null
    const placeholders = sql.join(
      values.map((v) => sql`${String(v)}`),
      sql`, `
    )

    switch (attribute) {
      case 'email': {
        const emails = values.map((v) => sql`${String(v).toLowerCase()}`)
        return sql`LOWER(u.email) IN (${sql.join(emails, sql`, `)})`
      }
      case 'plan':
        return sql`(u.metadata::jsonb->>'plan') IN (${placeholders})`
      case 'metadata_key': {
        const key = condition.metadataKey
        if (!key) return null
        return sql`(u.metadata::jsonb->>${key}) IN (${placeholders})`
      }
      case 'name':
        return sql`u.name IN (${placeholders})`
      case 'locale':
        return sql`u.locale IN (${placeholders})`
      case 'country': {
        const codes = values.map((v) => sql`${String(v).toUpperCase()}`)
        return sql`u.country IN (${sql.join(codes, sql`, `)})`
      }
      case 'signup_source':
        return sql`COALESCE((SELECT a.provider_id FROM account a WHERE a.user_id = u.id ORDER BY a.created_at ASC LIMIT 1), 'email') IN (${placeholders})`
      case 'principal_type':
        return sql`p.type IN (${placeholders})`
      default:
        return null
    }
  }

  switch (attribute) {
    case 'email_verified':
      return sql`u.email_verified = ${Boolean(value)}`

    case 'email': {
      // Email matching is case-insensitive: better-auth and most OAuth
      // providers normalize on the way in, but human-entered rules
      // ("email eq Alice@example.com") and pre-normalisation rows would
      // otherwise silently miss. LOWER both sides for eq/neq/comparators
      // AND inside stringOperatorSql for contains/starts_with/ends_with.
      const field = sql`LOWER(u.email)`
      const lowered = String(value).toLowerCase()
      const strResult = stringOperatorSql(field, operator, lowered)
      if (strResult) return strResult
      const sqlOp = OPERATOR_SQL[operator]
      if (!sqlOp) return null
      return sql`${field} ${sql.raw(sqlOp)} ${lowered}`
    }

    case 'created_at_days_ago': {
      const sqlOp = OPERATOR_SQL[operator]
      if (!sqlOp) return null
      return sql`(NOW() - p.created_at) ${sql.raw(sqlOp)} (${Number(value)} * INTERVAL '1 day')`
    }

    case 'plan': {
      const field = sql`(u.metadata::jsonb->>'plan')`
      const strResult = stringOperatorSql(field, operator, value)
      if (strResult) return strResult
      const sqlOp = OPERATOR_SQL[operator]
      if (!sqlOp) return null
      return sql`${field} ${sql.raw(sqlOp)} ${String(value)}`
    }

    case 'metadata_key': {
      const key = condition.metadataKey
      if (!key) return null
      const field = sql`(u.metadata::jsonb->>${key})`
      const strResult = stringOperatorSql(field, operator, value)
      if (strResult) return strResult
      const sqlOp = OPERATOR_SQL[operator]
      if (!sqlOp) return null
      if (typeof value === 'number') {
        return sql`${field}::numeric ${sql.raw(sqlOp)} ${value}`
      }
      return sql`${field} ${sql.raw(sqlOp)} ${String(value)}`
    }

    case 'post_count': {
      const sqlOp = OPERATOR_SQL[operator]
      if (!sqlOp) return null
      return sql`${activityCountSql('posts', true)} ${sql.raw(sqlOp)} ${Number(value)}`
    }

    case 'vote_count': {
      const sqlOp = OPERATOR_SQL[operator]
      if (!sqlOp) return null
      return sql`${activityCountSql('post_votes', false)} ${sql.raw(sqlOp)} ${Number(value)}`
    }

    case 'comment_count': {
      const sqlOp = OPERATOR_SQL[operator]
      if (!sqlOp) return null
      return sql`${activityCountSql('post_comments', true)} ${sql.raw(sqlOp)} ${Number(value)}`
    }

    case 'name': {
      const field = sql`u.name`
      const strResult = stringOperatorSql(field, operator, value)
      if (strResult) return strResult
      const sqlOp = OPERATOR_SQL[operator]
      if (!sqlOp) return null
      return sql`${field} ${sql.raw(sqlOp)} ${String(value)}`
    }

    case 'locale': {
      const field = sql`u.locale`
      const strResult = stringOperatorSql(field, operator, value)
      if (strResult) return strResult
      const sqlOp = OPERATOR_SQL[operator]
      if (!sqlOp) return null
      // PostgreSQL `NULL != 'x'` is NULL, not TRUE — so a bare neq silently
      // excludes every locale-unset user. Mirror is_not_set semantics for
      // 'neq' on this nullable column.
      if (operator === 'neq') {
        return sql`(${field} IS NULL OR ${field} != ${String(value)})`
      }
      return sql`${field} ${sql.raw(sqlOp)} ${String(value)}`
    }

    case 'country': {
      // Country codes are normalized uppercase on write (capture helper) —
      // uppercase the comparand too so admins typing "us" still match.
      const field = sql`u.country`
      const upperValue = String(value).toUpperCase()
      const strResult = stringOperatorSql(field, operator, upperValue)
      if (strResult) return strResult
      const sqlOp = OPERATOR_SQL[operator]
      if (!sqlOp) return null
      // NULL-safe neq: see 'locale' note above. Users with no country set
      // satisfy "country is not X" because they don't have country=X.
      if (operator === 'neq') {
        return sql`(${field} IS NULL OR ${field} != ${upperValue})`
      }
      return sql`${field} ${sql.raw(sqlOp)} ${upperValue}`
    }

    case 'last_active_days_ago': {
      // "Last active" must reflect actual activity, not just sign-in time.
      // Better Auth refreshes sessions on activity by bumping updated_at
      // while leaving created_at at the original sign-in instant — so
      // MAX(created_at) alone would mark a long-lived active session as
      // stale. COALESCE(updated_at, created_at) recovers the intended
      // semantics; created_at is the fallback for rows that pre-date the
      // updated_at bump.
      //
      // EXTRACT returns NULL when the user has no session — NULL fails
      // every comparison, so users who never signed in correctly do not
      // match numeric predicates. Use is_set / is_not_set for that
      // audience.
      const sqlOp = OPERATOR_SQL[operator]
      if (!sqlOp) return null
      return sql`EXTRACT(EPOCH FROM (NOW() - (SELECT MAX(COALESCE(s.updated_at, s.created_at)) FROM session s WHERE s.user_id = u.id))) / 86400 ${sql.raw(sqlOp)} ${Number(value)}`
    }

    case 'signup_source': {
      // No account row (magic-link / OTP only sign-ups) → COALESCE to 'email'
      // so admins can target that cohort explicitly.
      const sqlOp = OPERATOR_SQL[operator]
      if (!sqlOp) return null
      return sql`COALESCE((SELECT a.provider_id FROM account a WHERE a.user_id = u.id ORDER BY a.created_at ASC LIMIT 1), 'email') ${sql.raw(sqlOp)} ${String(value)}`
    }

    case 'principal_type': {
      const sqlOp = OPERATOR_SQL[operator]
      if (!sqlOp) return null
      return sql`p.type ${sql.raw(sqlOp)} ${String(value)}`
    }

    default:
      return null
  }
}

/** The rule's conditions as one boolean over `p`, `u` and `co`; null when none is usable. */
export function rulesConditionSql(rules: SegmentRules): ReturnType<typeof sql> | null {
  const conditionSqls = rules.conditions
    .map(buildConditionSql)
    .filter((c): c is NonNullable<typeof c> => c !== null)
  if (conditionSqls.length === 0) return null
  return rules.match === 'all'
    ? conditionSqls.reduce((acc, c) => sql`${acc} AND ${c}`)
    : conditionSqls.reduce((acc, c) => sql`${acc} OR ${c}`)
}

// Audience = identified end-users: role 'user' on a human principal
// (type='user'). The type guard excludes anonymous visitors, who also carry
// role='user' but must not match segments. The companies LEFT JOIN feeds the
// company_* predicates; people without a company keep a NULL co row.
export const audienceFromSql = () => sql`
    FROM principal p
    INNER JOIN "user" u ON u.id = p.user_id
    LEFT JOIN companies co ON co.id = p.company_id`
export const audienceWhereSql = () => sql`
    WHERE p.role = 'user'
      AND p.type = 'user'
      AND p.user_id IS NOT NULL
      AND p.test_owner_principal_id IS NULL`

/**
 * Evaluate a dynamic segment's rules and return the set of matching principal IDs.
 * Translates rules to SQL and does not load users into memory. `onlyPrincipalId`
 * narrows the same query to one person, so the audience guards stay the same.
 */
export async function resolveMatchingPrincipals(
  rules: SegmentRules,
  executor: import('@/lib/server/db').Transaction,
  onlyPrincipalId?: PrincipalId
): Promise<string[]> {
  const condition = rulesConditionSql(rules)
  if (!condition) return []

  const rows = await executor.execute(sql`
    SELECT p.id
    ${audienceFromSql()}
    ${audienceWhereSql()}
      ${onlyPrincipalId ? sql`AND p.id = ${toUuid(onlyPrincipalId)}` : sql``}
      AND (${condition})
  `)

  // db.execute() returns raw UUIDs from PostgreSQL, but the rest of the
  // evaluation logic uses Drizzle query builder which converts UUIDs to TypeIDs
  // via the typeIdColumn custom type. We must convert here to ensure the
  // Set-based diff in evaluateDynamicSegment compares like with like.
  return (rows as unknown as Array<{ id: string }>).map(
    (r) => fromUuid('principal', r.id) as string
  )
}

/**
 * Evaluate a single dynamic segment and sync the user_segments table.
 * Adds new matches, removes stale members.
 */
export async function evaluateDynamicSegment(segmentId: SegmentId): Promise<EvaluationResult> {
  const result = await db.transaction(async (tx) => {
    // Exclusive: no run for one person is mid-flight while the whole membership
    // is read and rewritten. The segment row lock also fences rule/name edits
    // while memberships and outbound intents commit.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(${segmentSyncLockKey(segmentId)})`)
    await tx.execute(sql`SELECT id FROM segments WHERE ${eq(segments.id, segmentId)} FOR SHARE`)
    const segment = await getSegment(segmentId, tx)
    if (!segment) throw new NotFoundError('SEGMENT_NOT_FOUND', `Segment ${segmentId} not found`)
    if (segment.type !== 'dynamic')
      throw new ValidationError('SEGMENT_TYPE_ERROR', 'Segment is not dynamic')
    // A person already held by another source (manual, api, widget, sso) is a
    // member: matching them adds nothing. Only the rows evaluation wrote are
    // its to remove.
    const currentMembers = await tx
      .select({ principalId: userSegments.principalId, addedBy: userSegments.addedBy })
      .from(userSegments)
      .where(eq(userSegments.segmentId, segmentId))
    const memberIds = new Set<string>(currentMembers.map((r) => r.principalId))
    const dynamicIds = currentMembers
      .filter((r) => r.addedBy === 'dynamic')
      .map((r) => r.principalId)
    const matchingIds = segment.rules?.conditions?.length
      ? await resolveMatchingPrincipals(segment.rules, tx)
      : []
    const matchingSet = new Set(matchingIds)
    const toAdd = matchingIds.filter((id) => !memberIds.has(id)) as PrincipalId[]
    const toRemove = dynamicIds.filter((id) => !matchingSet.has(id)) as PrincipalId[]
    if (toAdd.length)
      await tx
        .insert(userSegments)
        .values(
          toAdd.map((principalId) => ({ principalId, segmentId, addedBy: 'dynamic' as const }))
        )
        .onConflictDoNothing()
    if (toRemove.length)
      await tx
        .delete(userSegments)
        .where(
          and(
            eq(userSegments.segmentId, segmentId),
            eq(userSegments.addedBy, 'dynamic'),
            inArray(userSegments.principalId, toRemove)
          )
        )
    const { notifyUserSyncIntegrations } =
      await import('@/lib/server/integrations/user-sync-notify')
    await notifyUserSyncIntegrations(segment.name, toAdd, toRemove, { executor: tx, segmentId })
    return { segmentId, added: toAdd.length, removed: toRemove.length }
  })
  forgetRequestSegmentIds()
  return result
}

/**
 * Evaluate all active dynamic segments. Each segment commits or rolls back on
 * its own: one that fails is logged and reported, and the rest still run.
 */
export async function evaluateAllDynamicSegments(): Promise<
  Array<EvaluationResult | EvaluationFailure>
> {
  const dynamicSegments = await db
    .select({ id: segments.id })
    .from(segments)
    .where(and(eq(segments.type, 'dynamic'), isNull(segments.deletedAt)))

  const results: Array<EvaluationResult | EvaluationFailure> = []
  for (const seg of dynamicSegments) {
    const segmentId = seg.id as SegmentId
    try {
      results.push(await evaluateDynamicSegment(segmentId))
    } catch (err) {
      log.error({ err, segment_id: segmentId }, 'segment evaluation failed')
      results.push({ segmentId, error: 'Evaluation failed' })
    }
  }
  return results
}

/**
 * Get all segment members (principal IDs) for a given segment.
 */
export async function getSegmentMembers(segmentId: SegmentId): Promise<PrincipalId[]> {
  const rows = await db
    .select({ principalId: userSegments.principalId })
    .from(userSegments)
    .where(eq(userSegments.segmentId, segmentId))

  return rows.map((r) => r.principalId as PrincipalId)
}
