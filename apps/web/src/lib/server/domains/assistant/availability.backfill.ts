/**
 * The startup backfills that fill the Agent/Copilot availability flags of
 * snippets and guidance rules stored before the flags existed (migration
 * 0333), from their legacy column:
 *
 * - snippet audience 'public' => Agent + Copilot, 'team' => Copilot only,
 *   'internal' => neither;
 * - guidance owner 'agent' => Agent, 'copilot' => Copilot, 'workspace' =>
 *   neither (a Home chat rule keeps reaching the Home chat through its owner).
 *
 * This is the same mapping every reader already applies while a flag is NULL
 * (`COALESCE` in `./knowledge-availability`, and lib/shared/assistant/
 * availability.ts), so nothing anyone sees changes when a row is filled: the
 * walk only makes the flags the stored truth. A flag that is already set is
 * never overwritten, so a second run changes nothing. `updated_at` is left
 * alone.
 *
 * During a rolling deploy an older replica can still write a row without
 * flags after the walk has passed it, so each walk has a follow-up an hour
 * later. Readers stay correct either way.
 */
import { sql, type SQLWrapper } from 'drizzle-orm'
import { assistantGuidanceRules, assistantSnippets, type Transaction } from '@/lib/server/db'
import type {
  BackfillDb,
  BackfillRange,
  BackfillWalk,
  BatchedBackfill,
} from '@/lib/server/backfills/batched'

const REQUIRES = '0333_assistant_knowledge_availability'

function inRange(column: SQLWrapper, { fromId, toId }: BackfillRange) {
  return sql`${column} <= ${toId}::uuid AND (${fromId}::uuid IS NULL OR ${column} > ${fromId}::uuid)`
}

async function stepSnippets(tx: Transaction, range: BackfillRange): Promise<void> {
  const s = assistantSnippets
  await tx.execute(sql`
    UPDATE ${s} SET
      available_to_agent = COALESCE(available_to_agent, audience = 'public'),
      available_to_copilot = COALESCE(available_to_copilot, audience IN ('public', 'team'))
    WHERE ${inRange(s.id, range)}
      AND (available_to_agent IS NULL OR available_to_copilot IS NULL)`)
}

async function stepGuidance(tx: Transaction, range: BackfillRange): Promise<void> {
  const g = assistantGuidanceRules
  await tx.execute(sql`
    UPDATE ${g} SET
      available_to_agent = COALESCE(available_to_agent, agent = 'agent'),
      available_to_copilot = COALESCE(available_to_copilot, agent = 'copilot')
    WHERE ${inRange(g.id, range)}
      AND (available_to_agent IS NULL OR available_to_copilot IS NULL)`)
}

type Flags = { agent: boolean | null; copilot: boolean | null }

/**
 * Seed legacy rows (disabled, so no retrieval or guidance suite sharing the
 * database can match them) and return the check that the walk filled their
 * flags as the mapping says. The check removes them afterwards.
 */
function seededCheck(
  table: 'assistant_snippets' | 'assistant_guidance_rules',
  marker: string,
  expected: Record<string, Flags>
) {
  return async (check: BackfillDb): Promise<boolean> => {
    const label = table === 'assistant_snippets' ? sql`title` : sql`name`
    const rows = (await check.execute(sql`
      SELECT ${label} AS label, available_to_agent AS agent, available_to_copilot AS copilot
      FROM ${sql.identifier(table)} WHERE ${label} LIKE ${`${marker}%`}`)) as unknown as Array<
      Flags & { label: string }
    >
    await check.execute(
      sql`DELETE FROM ${sql.identifier(table)} WHERE ${label} LIKE ${`${marker}%`}`
    )
    return (
      rows.length === Object.keys(expected).length &&
      rows.every(
        (r) => expected[r.label]?.agent === r.agent && expected[r.label]?.copilot === r.copilot
      )
    )
  }
}

const snippetsWalk: BackfillWalk = {
  table: 'assistant_snippets',
  batchSize: 500,
  pauseMs: 20,
  step: stepSnippets,
  fixture: async (db) => {
    const marker = `snippet-availability-${crypto.randomUUID()}`
    const expected: Record<string, Flags> = {
      [`${marker}-public`]: { agent: true, copilot: true },
      [`${marker}-team`]: { agent: false, copilot: true },
      [`${marker}-internal`]: { agent: false, copilot: false },
      // Already set by a newer build: left as it is.
      [`${marker}-set`]: { agent: true, copilot: false },
    }
    await db.insert(assistantSnippets).values([
      { title: `${marker}-public`, content: 'x', audience: 'public', enabled: false },
      { title: `${marker}-team`, content: 'x', audience: 'team', enabled: false },
      { title: `${marker}-internal`, content: 'x', audience: 'internal', enabled: false },
      {
        title: `${marker}-set`,
        content: 'x',
        audience: 'internal',
        availableToAgent: true,
        availableToCopilot: false,
        enabled: false,
      },
    ])
    return seededCheck('assistant_snippets', marker, expected)
  },
}

const guidanceWalk: BackfillWalk = {
  table: 'assistant_guidance_rules',
  batchSize: 500,
  pauseMs: 20,
  step: stepGuidance,
  fixture: async (db) => {
    const marker = `guidance-availability-${crypto.randomUUID().slice(0, 8)}`
    const expected: Record<string, Flags> = {
      [`${marker}-agent`]: { agent: true, copilot: false },
      [`${marker}-copilot`]: { agent: false, copilot: true },
      [`${marker}-workspace`]: { agent: false, copilot: false },
      [`${marker}-set`]: { agent: true, copilot: true },
    }
    await db.insert(assistantGuidanceRules).values([
      { name: `${marker}-agent`, instruction: 'x', agent: 'agent', enabled: false },
      { name: `${marker}-copilot`, instruction: 'x', agent: 'copilot', enabled: false },
      { name: `${marker}-workspace`, instruction: 'x', agent: 'workspace', enabled: false },
      {
        name: `${marker}-set`,
        instruction: 'x',
        agent: 'agent',
        availableToAgent: true,
        availableToCopilot: true,
        enabled: false,
      },
    ])
    return seededCheck('assistant_guidance_rules', marker, expected)
  },
}

/** The follow-up of a walk: the same step again, after the rolling-deploy overlap. */
function withFollowUp(name: string, walk: BackfillWalk): BatchedBackfill {
  return {
    name,
    requiresMigration: REQUIRES,
    ...walk,
    followUp: { queue: 'ticket-frt-reconcile', delayMs: 60 * 60_000, ...walk },
  }
}

export const assistantSnippetAvailabilityBackfill = withFollowUp(
  'assistant-snippet-availability',
  snippetsWalk
)

export const assistantGuidanceAvailabilityBackfill = withFollowUp(
  'assistant-guidance-availability',
  guidanceWalk
)
