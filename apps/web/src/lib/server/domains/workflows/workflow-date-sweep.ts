import { fromUuid, toUuid, type WorkflowId } from '@quackback/ids'
import {
  and,
  asc,
  db,
  eq,
  gt,
  isNull,
  sql,
  ticketConversations,
  workflows,
  type Workflow,
} from '@/lib/server/db'
import { kvGet, kvSet } from '@/lib/server/kv/pg-kv'
import { logger } from '@/lib/server/logger'
import { getExecuteRows } from '@/lib/server/utils/execute-rows'
import { attributeDay, dateTarget } from '@/lib/shared/conversation/date-rules'
import { savedMoment } from '@/lib/shared/moment'
import { shiftDays, workspaceDay } from '@/lib/shared/office-hours'
import { getOfficeHoursSchedule } from '../settings/settings.office-hours'
import { dispatchWorkflowTrigger } from './dispatcher'
import {
  activeDate,
  approvalKey,
  claimDate,
  DATE_GRACE_MS,
  dateRule,
  dueAt,
  nine,
  startTicketDates,
} from './workflow-date'

const WORKFLOWS = 4
const PAGE = 50_000
const BATCH = 100
const CLOCK_CHANGE_MS = 2 * 60 * 60_000
const CURSOR = 'workflow:date:cursor'
const log = logger.child({ component: 'workflow-date' })

function live() {
  return and(
    eq(workflows.triggerType, 'date.reached'),
    eq(workflows.status, 'live'),
    isNull(workflows.deletedAt)
  )
}

export async function hasDateWorkflow() {
  const [row] = await db.select({ id: workflows.id }).from(workflows).where(live()).limit(1)
  return !!row
}

type Candidate = { id: string; day: string | null; n: string }

async function scan(
  workflow: Pick<Workflow, 'id' | 'triggerSettings' | 'updatedAt'>,
  zone: string,
  now: Date,
  onTickets = false
) {
  const rule = dateRule(workflow.triggerSettings)
  const revision = workflow.updatedAt.getTime()
  if (!rule || (await kvGet(approvalKey(workflow.id))) !== workflow.triggerSettings.dateField)
    return
  const { key, typeId, offset } = rule
  const type = await db.transaction((tx) => activeDate(tx, rule))
  if (!type) return
  const timed = type === 'date_time'
  const today = workspaceDay(zone, now)
  const at = nine(today, zone)
  const morning = at <= now.getTime() && at >= now.getTime() - DATE_GRACE_MS
  if (!timed && !morning && offset >= 0) return
  const scheduled = dateTarget('on', -offset, today)!
  const first = offset < 0 ? today : scheduled
  const last = offset < 0 && at > now.getTime() ? dateTarget('on', -1, scheduled)! : scheduled
  const since = new Date(now.getTime() - DATE_GRACE_MS).toISOString()
  // A form answer is always on a ticket. A workspace field is on the
  // conversation, or on a ticket that has none.
  const source = typeId || onTickets ? sql`tickets` : sql`conversations`
  const recent = typeId
    ? sql`updated_at >= ${since}::timestamptz`
    : sql`coalesce(custom_attributes->${key}::text->>'at' >= ${since},created_at >= ${since}::timestamptz)`
  // The clocks may change between a moment and its reminder. Read a little
  // wide here, and let the exact time decide below.
  const iso = (ms: number) => new Date(ms).toISOString()
  const from = iso(Date.parse(shiftDays(since, -offset, zone)) - CLOCK_CHANGE_MS)
  const until = iso(Date.parse(shiftDays(iso(now.getTime()), -offset, zone)) + CLOCK_CHANGE_MS)
  const matches = timed
    ? sql`(day between ${from} and ${until} or (recent and day between ${iso(now.getTime())} and ${until}))`
    : offset >= 0
      ? sql`day = ${scheduled}`
      : sql`(day between ${first} and ${last} and (recent or (${morning} and day = ${scheduled})))`
  const due = onTickets
    ? sql`(${matches} and not exists (
        select 1 from ticket_conversations l where l.ticket_id = p.id and l.ticket_type = 'customer'
      ))`
    : matches
  const cursor = CURSOR + ':' + workflow.id + (onTickets ? ':tickets' : '')
  const after = await kvGet<string>(cursor)
  const width = timed ? 24 : 10
  const day = typeId
    ? sql`case when ticket_type_id=${toUuid(typeId)}::uuid and deleted_at is null then left(custom_attributes->>${key},${width}) end`
    : onTickets
      ? sql`case when deleted_at is null then left(custom_attributes->${key}::text->>'v',${width}) end`
      : sql`left(coalesce(custom_attributes->${key}::text->>'v',custom_attributes->>${key}),${width})`
  // Limit before filtering JSON, even when no dates match. The last row
  // carries the resume position for a sparse page.
  const result = await db.execute(sql`
    select id, n, case when ${due} then day end as day from (
      select id, row_number() over(order by id) n, ${day} as day, ${offset < 0 ? recent : sql`false`} as recent
      from ${source}
      ${after ? sql`where id > ${after}::uuid` : sql``}
      order by id limit ${PAGE}
    ) p where n=${PAGE} or ${due} limit ${BATCH + 1}
  `)
  const rows = getExecuteRows<Candidate>(result)
  const page = rows.slice(0, BATCH)
  for (const row of page) {
    if (!row.day) continue
    if (timed) {
      if (!savedMoment(row.day)) continue
      const due = dueAt(row.day, offset, zone)
      if (due > now.getTime() || (offset >= 0 && due < now.getTime() - DATE_GRACE_MS)) continue
    } else if (!attributeDay(row.day) || row.day < first || row.day > last) continue
    const ticketId = typeId || onTickets ? fromUuid('ticket', row.id) : undefined
    const conversationId = ticketId
      ? ((
          await db
            .select({ id: ticketConversations.conversationId })
            .from(ticketConversations)
            .where(
              and(
                eq(ticketConversations.ticketId, ticketId),
                eq(ticketConversations.ticketType, 'customer')
              )
            )
        )[0]?.id ?? null)
      : fromUuid('conversation', row.id)
    const reminder = { conversationId, ticketId, day: row.day, zone, revision }
    const seen = `workflow:date:checked:${workflow.id}:${conversationId ?? ticketId}:${revision}:${zone}:${row.day}`
    if (await kvGet(seen)) continue
    try {
      let valid = true
      await dispatchWorkflowTrigger(
        {
          triggerType: 'date.reached',
          conversationId,
          ...(ticketId ? { ticketId } : {}),
          actorType: 'user',
          message: null,
        },
        {
          targetWorkflowId: workflow.id,
          claimDate: async (tx, wf) => {
            const claimed = await claimDate(tx, wf, reminder)
            valid = claimed !== false
            return claimed === true
          },
        }
      )
      // Don't reconsider failed audience, window or cap checks on every tick.
      // A stale candidate (e.g. an unrelated ticket edit) isn't a decision.
      if (valid) await kvSet(seen, true, DATE_GRACE_MS / 1000)
    } catch {
      log.error({ workflowId: workflow.id, conversationId, ticketId }, 'Date trigger failed')
    }
  }
  const end = page.at(-1)
  await kvSet(cursor, rows.length > BATCH || Number(end?.n) === PAGE ? end?.id : null, 86400)
}

export async function runDateSweep() {
  const after = await kvGet<WorkflowId>(CURSOR)
  const rules = await db
    .select({
      id: workflows.id,
      triggerSettings: workflows.triggerSettings,
      updatedAt: workflows.updatedAt,
    })
    .from(workflows)
    .where(and(live(), after ? gt(workflows.id, after) : undefined))
    .orderBy(asc(workflows.id))
    .limit(WORKFLOWS + 1)
  if (rules.length) {
    await startTicketDates()
    const { timezone } = await getOfficeHoursSchedule()
    for (const workflow of rules.slice(0, WORKFLOWS)) {
      await scan(workflow, timezone, new Date())
      if (!dateRule(workflow.triggerSettings)?.typeId)
        await scan(workflow, timezone, new Date(), true)
    }
  }
  await kvSet(CURSOR, rules.length > WORKFLOWS ? rules[WORKFLOWS - 1]!.id : null, 86400)
}
