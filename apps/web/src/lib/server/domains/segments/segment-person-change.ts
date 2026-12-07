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
import { db, eq, principal } from '@/lib/server/db'
import type { PrincipalId, UserId } from '@quackback/ids'
import { logger } from '@/lib/server/logger'
import { afterCommit } from '@/lib/server/workspaces/after-commit'
import { evaluateDynamicSegmentsForPrincipal } from './segment-person.evaluation'
import { EVERY_PERSON_FIELD, type PersonField } from './segment-person-fields'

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

async function principalOf(person: PersonRef): Promise<PrincipalId | null> {
  if ('principalId' in person) return person.principalId
  const row = await db.query.principal.findFirst({
    where: eq(principal.userId, person.userId),
    columns: { id: true },
  })
  return (row?.id as PrincipalId | undefined) ?? null
}
