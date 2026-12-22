/** A team ID alone cannot distinguish "unchanged" from a transfer away
 * and back. Only conversations with a pending handoff need a revision.
 * Compare and change it under the same row lock as the team itself. */
import { randomUUID } from 'node:crypto'
import type { ConversationId, TeamId } from '@quackback/ids'
import {
  and,
  conversations,
  desc,
  eq,
  events,
  sql,
  type Conversation,
  type Transaction,
} from '@/lib/server/db'
import { kvGet, kvSet } from '@/lib/server/kv/pg-kv'

type Writer = Pick<Transaction, 'select' | 'execute'>

type TeamRevision = {
  team: TeamId | null
  version: string
  through: string
  byRun?: string
  until: number
}

export type TeamSkip = 'newer' | 'unverified'
export type TeamWatch = {
  version: string
  runId: string
  afterWait: boolean
  onSkip: (reason: TeamSkip) => void
}

function key(id: ConversationId) {
  return `conversation:team-revision:${id}`
}

async function save(tx: Writer, id: ConversationId, next: TeamRevision) {
  const seconds = Math.ceil((next.until - Date.now()) / 1000)
  if (seconds > 0) await kvSet(key(id), next, seconds, { executor: tx })
}

// While servers overlap, a previous writer can update the team and emit
// the existing event without rotating a revision. Its event can veto a
// transfer, even if the team has been moved back in the meantime.
async function latestEvent(tx: Writer, id: ConversationId) {
  const [last] = await tx
    .select({ id: events.id })
    .from(events)
    .where(and(eq(events.entityType, 'conversation'), eq(events.entityId, id)))
    .orderBy(desc(events.id))
    .limit(1)
  return String(last?.id ?? 0)
}

async function teamChanged(
  tx: Writer,
  id: ConversationId,
  since: { through: string } | { at: string }
) {
  const [change] = await tx
    .select({ id: events.id })
    .from(events)
    .where(
      and(
        eq(events.entityType, 'conversation'),
        eq(events.entityId, id),
        eq(events.type, 'conversation.assigned'),
        'through' in since
          ? sql`${events.id} > ${since.through}::bigint`
          : sql`${events.occurredAt} >= ${since.at}::timestamptz`,
        sql`${events.payload} ? 'assignedTeamId' AND ${events.payload} ? 'previousTeamId'`,
        sql`(${events.payload}->>'assignedTeamId') IS DISTINCT FROM (${events.payload}->>'previousTeamId')`
      )
    )
    .limit(1)
  return !!change
}

export async function watchTeam(
  tx: Writer,
  id: ConversationId,
  seconds: number,
  legacyRunStartedAt?: Date
) {
  const [chat] = await tx
    .select({ team: conversations.assignedTeamId })
    .from(conversations)
    .where(eq(conversations.id, id))
    .for('no key update')
  if (!chat) throw new Error('Conversation disappeared before routing')
  const current = await kvGet<TeamRevision>(key(id), { executor: tx })
  const last =
    current?.team === chat.team && !(await teamChanged(tx, id, current))
      ? current
      : { version: randomUUID(), team: chat.team, through: await latestEvent(tx, id) }
  // A shorter rule that starts later must not shorten a longer wait.
  const until = Math.max(current?.until ?? 0, Date.now() + seconds * 1000)
  await save(tx, id, { ...last, until })
  // A previous worker didn't track the team. Use the database start time,
  // since a decision can predate the last wait and older timers have no
  // wait timestamp. Recorded changes can veto a handoff, never prove who
  // made it. Check once before this claim makes any changes of its own.
  if (legacyRunStartedAt && (await teamChanged(tx, id, { at: legacyRunStartedAt.toISOString() })))
    return 'superseded'
  return last.version
}

export async function teamSkipReason(
  tx: Transaction,
  chat: Conversation,
  watch: TeamWatch,
  onlyIfNoTeam: boolean
): Promise<TeamSkip | undefined> {
  const current = await kvGet<TeamRevision>(key(chat.id), { executor: tx })
  if (!current) return 'unverified'
  if (current.team !== chat.assignedTeamId || (await teamChanged(tx, chat.id, current)))
    return 'newer'
  if (current.byRun === watch.runId) return
  if (current.version !== watch.version) return 'newer'
  if (onlyIfNoTeam && current.team) return 'unverified'
}

/** Never rotate for an individual assignment or for reselecting a team. */
export async function recordTeamChange(tx: Transaction, chat: Conversation, runId?: string) {
  const current = await kvGet<TeamRevision>(key(chat.id), { executor: tx })
  if (current)
    await save(tx, chat.id, {
      team: chat.assignedTeamId,
      through: await latestEvent(tx, chat.id),
      version: randomUUID(),
      byRun: runId,
      until: current.until,
    })
}
