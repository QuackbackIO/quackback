/**
 * A workflow run on a ticket that has no conversation. The engine is the same;
 * this holds what differs: when such a run must end, which steps it cannot take,
 * and how each remaining step reaches the ticket through the ticket services.
 *
 * Removing a person locks the person, then runs, then tickets. A step here keeps
 * that order, and saves its receipt, or that it began, with the ticket's change.
 */
import { isTypeId, type PrincipalId, type TicketId } from '@quackback/ids'
import {
  and,
  db,
  eq,
  isNull,
  principal,
  teams,
  ticketConversations,
  tickets,
  workflowRuns,
  type Transaction,
  type Workflow,
  type WorkflowRun,
} from '@/lib/server/db'
import { boundedServiceActor } from '@/lib/server/policy/service-actor'
import { ensureAssistantPrincipal } from '../assistant/assistant.principal'
import { setConversationAttribute } from '../conversation-attributes/set-attribute.service'
import { lockWorkflowAssignee, removedTeammate } from '../principals/inbox-assignment'
import { applySlaToTicket } from '../sla/ticket-sla.service'
import { addTicketNote } from '../tickets/ticket-message.service'
import { assignTicket, setTicketPriority, setTicketStatus } from '../tickets/ticket.service'
import { deliverWorkflowWebhook, type WorkflowAction } from './action.executor'
import { TICKET_RUN_PERMISSIONS } from './workflow-actor-permissions'
import type { AssignmentOrder, Owners } from './workflow-assignment'
import { beginAction, finishAction, runningClaim } from './workflow-checkpoint'
import { publishTicket, setWorkflowField } from './workflow-field'
import { notifyTeammates } from './workflow-notification'
import { readCursor } from './workflow-wait-queue'

export type TicketRunEnd = 'interrupted:ticket_deleted' | 'interrupted:conversation_linked'

export async function lockTicket(
  tx: Transaction,
  id: TicketId,
  strength: 'share' | 'no key update'
) {
  await tx.select({ id: tickets.id }).from(tickets).where(eq(tickets.id, id)).for(strength)
}

/**
 * A run never moves to a conversation linked later: nothing on that conversation
 * could have interrupted it. Read after taking the ticket lock, which a linker
 * and a delete both need.
 */
export async function ticketRunEnded(
  executor: typeof db | Transaction,
  id: TicketId
): Promise<TicketRunEnd | null> {
  const [row] = await executor
    .select({ deletedAt: tickets.deletedAt, conversationId: ticketConversations.conversationId })
    .from(tickets)
    .leftJoin(
      ticketConversations,
      and(
        eq(ticketConversations.ticketId, tickets.id),
        eq(ticketConversations.ticketType, 'customer')
      )
    )
    .where(eq(tickets.id, id))
  if (!row || row.deletedAt) return 'interrupted:ticket_deleted'
  return row.conversationId ? 'interrupted:conversation_linked' : null
}

/** Why a ticket with no conversation cannot take this step. */
export function ticketStepSkip(action: WorkflowAction): 'ticket_skipped:no_conversation' | null {
  switch (action.type) {
    case 'set_priority':
    case 'assign_agent':
    case 'assign_team':
    case 'set_field':
    case 'set_attribute':
    case 'set_ticket_status':
    case 'notify_teammates':
    case 'add_note':
    case 'send_webhook':
      return null
    case 'apply_sla':
      return action.target === 'ticket' ? null : 'ticket_skipped:no_conversation'
    default:
      return 'ticket_skipped:no_conversation'
  }
}

export class TicketRunEnded extends Error {
  constructor(readonly reason: TicketRunEnd) {
    super(reason)
  }
}

/** Raised under the ticket lock, so nothing of the step is kept. */
export class TicketStepSkipped extends Error {
  constructor(readonly reason: string) {
    super(reason)
  }
}

interface TicketStep {
  /** This attempt's copy. The caller adopts its cursor once the step commits. */
  run: WorkflowRun
  workflow: Workflow
  ticketId: TicketId
  index: number
  outcome: { assistantDeclined: boolean; parkedBlockSkipped: boolean }
  effectsStarted: boolean
  /** Owners a background rule may still replace. */
  owners?: Owners
  order?: AssignmentOrder
}

export async function applyTicketAction(action: WorkflowAction, step: TicketStep): Promise<void> {
  const { run, workflow, ticketId, index } = step
  const actor = (principalId: PrincipalId | null = null) =>
    boundedServiceActor(TICKET_RUN_PERMISSIONS, principalId)

  const claim = async (tx: Transaction) => {
    const [held] = await tx
      .select({ id: workflowRuns.id })
      .from(workflowRuns)
      .where(runningClaim(run))
      .for('update')
    if (!held) throw new Error('Workflow lost its claim before a ticket step')
    await lockTicket(tx, ticketId, 'no key update')
    const ended = await ticketRunEnded(tx, ticketId)
    if (ended) throw new TicketRunEnded(ended)
  }
  const finish = async (tx: Transaction, assigned?: Partial<Owners>, effectsStarted = true) => {
    const owners = assigned && step.owners ? { ...step.owners, ...assigned } : undefined
    const outcome = {
      ...step.outcome,
      effectsStarted: step.effectsStarted || effectsStarted,
      ...(owners ? { owners } : {}),
      ...(effectsStarted ? {} : { onlySkips: true }),
    }
    if (!(await finishAction(run, index, outcome, tx)))
      throw new Error('Workflow lost its claim before a ticket step')
    if (assigned && step.order) {
      const winners = {
        ...step.order.winners,
        ...(assigned.team ? { team: run.workflowId } : {}),
        ...(assigned.agent ? { agent: run.workflowId } : {}),
      }
      await step.order.progress?.recordWinners(tx, winners)
      Object.assign(step.order.winners, winners)
    }
  }
  const beforeWrite = async (tx: Transaction) => {
    await claim(tx)
    await finish(tx)
  }
  // A status or an owner is followed by events, notices and linked tickets after
  // its commit. Finish only once those are done, so a crash is not hidden.
  const begin = async (tx: Transaction) => {
    if (!(await beginAction(run, action, tx)))
      throw new Error('Workflow lost its claim before a ticket step')
  }
  const unlessNewer = async (tx: Transaction, side: keyof Owners) => {
    if (!step.owners) return
    const [current] = await tx
      .select({ agent: tickets.assigneePrincipalId, team: tickets.assigneeTeamId })
      .from(tickets)
      .where(eq(tickets.id, ticketId))
    if (current?.[side] !== step.owners[side])
      throw new TicketStepSkipped('assignment_skipped:newer')
  }

  switch (action.type) {
    case 'set_priority':
      await setTicketPriority(ticketId, action.priority, actor(), beforeWrite)
      return
    case 'set_ticket_status':
      await setTicketStatus(ticketId, action.statusId, actor(), {
        beforeWrite: async (tx) => {
          await claim(tx)
          await begin(tx)
        },
      })
      await db.transaction((tx) => finish(tx))
      return
    case 'assign_agent': {
      const agent = action.principalId
      const present = async (executor: typeof db | Transaction, lock?: Transaction) => {
        const person = lock
          ? (await lockWorkflowAssignee(lock, agent)).person
          : (await executor.select().from(principal).where(eq(principal.id, agent)))[0]
        if (isTypeId(agent, 'principal') && removedTeammate(person))
          throw new TicketStepSkipped('assignment_skipped:missing_agent')
      }
      await present(db)
      await assignTicket(ticketId, { assigneePrincipalId: agent }, actor(), async (tx) => {
        await present(tx, tx)
        await claim(tx)
        await unlessNewer(tx, 'agent')
        await begin(tx)
      })
      await db.transaction((tx) => finish(tx, { agent }))
      return
    }
    case 'assign_team': {
      const team = action.teamId
      const present = async (executor: typeof db | Transaction) => {
        const [row] = await executor
          .select({ id: teams.id })
          .from(teams)
          .where(and(eq(teams.id, team), isNull(teams.deletedAt)))
        if (!row) throw new TicketStepSkipped('assignment_skipped:missing_team')
      }
      await present(db)
      await assignTicket(ticketId, { assigneeTeamId: team }, actor(), async (tx) => {
        await claim(tx)
        await present(tx)
        await unlessNewer(tx, 'team')
        await begin(tx)
      })
      await db.transaction((tx) => finish(tx, { team }))
      return
    }
    case 'set_attribute': {
      await db.transaction(async (tx) => {
        await beforeWrite(tx)
        await setConversationAttribute(
          { ticketId },
          action.key,
          action.value,
          'workflow',
          undefined,
          {
            tx,
            principalId: null,
            workflowId: workflow.id,
            cause: readCursor(run).workflowCause,
          }
        )
      })
      await publishTicket(ticketId)
      return
    }
    case 'set_field':
      await setWorkflowField(action, {
        conversationId: null,
        ticketId,
        actor: actor(),
        workflowId: workflow.id,
        workflowCause: readCursor(run).workflowCause,
        lockFieldRun: claim,
        onFieldDecision: async (tx, skip) => {
          if (skip === 'empty') throw new TicketStepSkipped('field_skipped:empty')
          if (skip) throw new TicketStepSkipped('ticket_skipped:wrong_type')
          await finish(tx)
        },
      })
      return
    case 'notify_teammates':
      await notifyTeammates(action, {
        conversationId: null,
        ticketId,
        actor: actor(),
        runId: run.id,
        workflowId: workflow.id,
        workflowName: workflow.name,
        subjectPrincipalId: run.subjectPrincipalId,
        ticketNotification: true,
        onNotification: async (tx, delivered) => {
          await claim(tx)
          await finish(tx, undefined, delivered)
        },
      })
      return
    case 'add_note': {
      const assistant = await ensureAssistantPrincipal()
      await addTicketNote(actor(assistant.id), { ticketId, content: action.body }, beforeWrite)
      return
    }
    case 'apply_sla':
      await db.transaction(async (tx) => {
        await claim(tx)
        const [ticket] = await tx
          .select({ type: tickets.type })
          .from(tickets)
          .where(eq(tickets.id, ticketId))
        if (ticket?.type === 'tracker') throw new TicketStepSkipped('ticket_skipped:wrong_type')
        await applySlaToTicket(ticketId, action.policyId, undefined, { tx, explicit: true })
        await finish(tx)
      })
      return
    case 'send_webhook': {
      if (!action.nodeId) throw new Error('send_webhook requires an action identity')
      // The request may have been received even if its response is lost.
      await deliverWorkflowWebhook(action.url, `workflow:${run.id}:${action.nodeId}`, {
        conversationId: null,
        ticketId,
        workflowId: workflow.id,
        runId: run.id,
        actionId: action.nodeId,
      })
      await db.transaction((tx) => finish(tx))
      return
    }
    default:
      throw new Error(`${action.type} needs a conversation`)
  }
}
