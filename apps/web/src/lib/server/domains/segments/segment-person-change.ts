/**
 * The one call every writer of a person's details makes after its write.
 *
 * Dynamic segments otherwise move only on their schedule, so for up to an hour
 * a person whose details changed keeps access the portal should withdraw, or
 * misses access it should grant. This re-evaluates, for that person alone, the
 * segments whose rules read what changed (`segment-person-fields.ts`).
 *
 * It never fails the write it follows: an error is logged and swallowed. Inside
 * a transaction it waits for the commit, so it reads what was written and
 * never asks the pool for a second connection while the transaction holds one.
 */
import { db, eq, and, isNull, principal, segments, type SegmentRules } from '@/lib/server/db'
import type { PrincipalId, UserId } from '@quackback/ids'
import { logger } from '@/lib/server/logger'
import { afterCommit } from '@/lib/server/workspaces/after-commit'
import { isTeamMember } from '@/lib/shared/roles'
import { enqueueJob } from '@/lib/server/jobs/job-queue'
import { evaluateDynamicSegmentsForPrincipal } from './segment-person.evaluation'
import {
  EVERY_PERSON_FIELD,
  segmentReadsChangedField,
  type PersonField,
} from './segment-person-fields'

const log = logger.child({ component: 'segment-person-change' })

export type PersonRef = { principalId: PrincipalId } | { userId: UserId }

/**
 * Re-evaluate dynamic segments for one person after `fields` changed.
 * `trigger` names the writer in the log. No field, no query.
 */
export async function reevaluateSegmentsForPerson(
  person: PersonRef,
  fields: Iterable<PersonField>,
  trigger: string
): Promise<void> {
  const changed = [...new Set(fields)]
  if (changed.length === 0) return
  await afterCommit(async () => {
    try {
      const principalId = await principalOf(person)
      if (!principalId) return
      const { added, removed, deferred } = await evaluateDynamicSegmentsForPrincipal(
        principalId,
        changed
      )
      if (added.length === 0 && removed.length === 0) return
      log.info(
        { principal_id: principalId, added, removed, deferred, trigger, fields: changed },
        'segments re-evaluated after a person changed'
      )
    } catch (err) {
      const who =
        'userId' in person ? { user_id: person.userId } : { principal_id: person.principalId }
      log.error({ err, trigger, ...who }, 'segment re-evaluation after a person changed failed')
    }
  })
}

/**
 * Re-evaluate every dynamic segment for a person new to the segment audience:
 * just created, upgraded from anonymous, or moved onto or off the team.
 */
export function reevaluateSegmentsForNewcomer(person: PersonRef, trigger: string): Promise<void> {
  return reevaluateSegmentsForPerson(person, [EVERY_PERSON_FIELD], trigger)
}

/**
 * For the principal factory: `row` was just made, or its role just moved from
 * `previousRole`. Re-evaluates every dynamic segment when that took a person
 * into or out of the segment audience, which is human principals who are not
 * on the team. A service principal or a visitor is never in it, a teammate
 * made is not, and a move between team roles changes nothing.
 */
export async function reevaluateSegmentsForAudience(
  row: { id: string; type: string; role: string },
  trigger: string,
  previousRole?: string
): Promise<void> {
  if (row.type !== 'user') return
  const wasCustomer = previousRole !== undefined && !isTeamMember(previousRole)
  if (!isTeamMember(row.role) === wasCustomer) return
  await reevaluateSegmentsForNewcomer({ principalId: row.id as PrincipalId }, trigger)
}

/** The full evaluation's queue and attempts; `jobs/definitions.ts` holds the same. */
const SEGMENT_EVALUATION_QUEUE = 'segment-evaluation'
const SEGMENT_EVALUATION_ATTEMPTS = 3

/**
 * After one write changed `fields` for many people at once (deleting a
 * company detaches every member): queue a full evaluation of each dynamic
 * segment whose rules read them. Going person by person in the request would
 * cost a run per member; the job settles them all, shortly after the commit.
 * Like the call for one person, it never fails the write it follows.
 */
export async function reevaluateSegmentsForEveryone(
  fields: Iterable<PersonField>,
  trigger: string
): Promise<void> {
  const changed = new Set(fields)
  await afterCommit(async () => {
    try {
      const rows = await db
        .select({ id: segments.id, rules: segments.rules })
        .from(segments)
        .where(and(eq(segments.type, 'dynamic'), isNull(segments.deletedAt)))
      const reading = rows.filter((row) =>
        segmentReadsChangedField(row.rules as SegmentRules | null, changed)
      )
      for (const { id } of reading) {
        await enqueueJob({
          queue: SEGMENT_EVALUATION_QUEUE,
          payload: { segmentId: id },
          maxAttempts: SEGMENT_EVALUATION_ATTEMPTS,
        })
      }
      if (reading.length === 0) return
      log.info(
        { segment_ids: reading.map((row) => row.id), trigger, fields: [...changed] },
        'segments queued for evaluation after many people changed'
      )
    } catch (err) {
      log.error({ err, trigger }, 'queueing segment evaluations after many people changed failed')
    }
  })
}

async function principalOf(person: PersonRef): Promise<PrincipalId | null> {
  if ('principalId' in person) return person.principalId
  const row = await db.query.principal.findFirst({
    where: eq(principal.userId, person.userId),
    columns: { id: true },
  })
  return (row?.id as PrincipalId | undefined) ?? null
}
