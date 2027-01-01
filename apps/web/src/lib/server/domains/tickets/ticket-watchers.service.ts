/**
 * Ticket watchers, the people-facing side: watching a ticket yourself, and a
 * teammate adding or removing someone else. The one service the inbox's server
 * fns, the REST API and the MCP tools all call, so every surface applies the
 * same rules:
 *
 * - Watching yourself is a read-side action: `ticket.view` plus being able to
 *   see the ticket (`assertTicketVisible`), the same as reading it.
 * - Changing someone else's watch is `ticket.assign`, the established "manage
 *   this ticket's people" permission, on a ticket the caller can see.
 * - Only an active teammate who can see the ticket can be added
 *   (`addManualTicketWatcher`). A teammate scoped to their own and their teams'
 *   tickets would otherwise get bells for a ticket that opens as NotFound for
 *   them; customers follow their own tickets.
 * - A personal API key acts for its creator: its own watch is the creator's.
 *
 * Every hand-made change announces itself once, on a real change only:
 * `ticket.subscriber_added` / `ticket.subscriber_removed` (webhook, plus a bell
 * for the person a teammate added), and, when someone else changed the watch,
 * a `watcher.added` / `watcher.removed` entry on the ticket's timeline.
 * Automatic watches (requester, assignee, replier) stay quiet side effects of
 * the writes that make them, in ticket-subscription.service.ts.
 */
import { db, eq, principal } from '@/lib/server/db'
import type { PrincipalId, TicketId } from '@quackback/ids'
import { can } from '@/lib/server/policy/authorize'
import { rowScopePrincipalId, type Actor } from '@/lib/server/policy/types'
import { PERMISSIONS, type PermissionKey } from '@/lib/shared/permissions'
import { ForbiddenError } from '@/lib/shared/errors'
import { assertTicketVisible } from './ticket.service'
import {
  addManualTicketWatcher,
  subscribeToTicket,
  unsubscribeFromTicket,
  listTicketWatchers,
  type TicketWatcher,
} from './ticket-subscription.service'
import { recordTicketActivity } from './ticket-activity.service'
import { emitTicketSubscriberAdded, emitTicketSubscriberRemoved } from './ticket.webhooks'

function assertCan(actor: Actor, permission: PermissionKey, action: string): void {
  if (!can(actor, permission)) throw new ForbiddenError('FORBIDDEN', `You cannot ${action}`)
}

/** The person whose own watch this is: a personal key's creator, else the actor. */
function requirePerson(actor: Actor): PrincipalId {
  const person = rowScopePrincipalId(actor)
  if (!person) throw new ForbiddenError('FORBIDDEN', 'You must be signed in')
  return person
}

/** Who to announce the change as. A change to your own watch is yours even
 *  through a personal key, so it never bells you as if someone else made it. */
function announcedBy(actor: Actor, subscriber: PrincipalId): Actor {
  return rowScopePrincipalId(actor) === subscriber ? { ...actor, principalId: subscriber } : actor
}

async function displayNameOf(principalId: PrincipalId): Promise<string | null> {
  const [row] = await db
    .select({ displayName: principal.displayName })
    .from(principal)
    .where(eq(principal.id, principalId))
    .limit(1)
  return row?.displayName ?? null
}

/** The caller's gate for managing other people's watches on one ticket. */
async function assertCanManageWatchers(ticketId: TicketId, actor: Actor) {
  assertCan(actor, PERMISSIONS.TICKET_ASSIGN, "change this ticket's watchers")
  return assertTicketVisible(ticketId, actor)
}

/** Everyone watching the ticket, for a caller who can see it. */
export async function listWatchersOfTicket(
  ticketId: TicketId,
  actor: Actor
): Promise<TicketWatcher[]> {
  assertCan(actor, PERMISSIONS.TICKET_VIEW, "see this ticket's watchers")
  await assertTicketVisible(ticketId, actor)
  return listTicketWatchers(ticketId)
}

/** Start watching a ticket yourself (reason 'manual'). */
export async function watchTicketForSelf(
  ticketId: TicketId,
  actor: Actor
): Promise<{ added: boolean }> {
  assertCan(actor, PERMISSIONS.TICKET_VIEW, 'watch this ticket')
  const self = requirePerson(actor)
  const ticket = await assertTicketVisible(ticketId, actor)
  const added = await subscribeToTicket(self, ticketId, 'manual')
  if (added) void emitTicketSubscriberAdded(announcedBy(actor, self), ticket, self, 'manual')
  return { added }
}

/** Stop watching a ticket yourself. */
export async function unwatchTicketForSelf(
  ticketId: TicketId,
  actor: Actor
): Promise<{ removed: boolean }> {
  assertCan(actor, PERMISSIONS.TICKET_VIEW, 'unwatch this ticket')
  const self = requirePerson(actor)
  const ticket = await assertTicketVisible(ticketId, actor)
  const reason = await unsubscribeFromTicket(self, ticketId)
  if (reason) void emitTicketSubscriberRemoved(announcedBy(actor, self), ticket, self, reason)
  return { removed: reason !== null }
}

/**
 * Add a teammate as a watcher. Refuses anyone who is not a teammate, and a
 * teammate who cannot see the ticket. Adding someone already watching changes
 * nothing (their reason and mute stand) and announces nothing.
 */
export async function addTicketWatcher(
  ticketId: TicketId,
  targetPrincipalId: PrincipalId,
  actor: Actor
): Promise<{ added: boolean }> {
  const ticket = await assertCanManageWatchers(ticketId, actor)

  const added = await addManualTicketWatcher(targetPrincipalId, ticketId)
  if (added) {
    const by = announcedBy(actor, targetPrincipalId)
    if (targetPrincipalId !== by.principalId) {
      recordTicketActivity({
        ticketId,
        principalId: actor.principalId,
        type: 'watcher.added',
        metadata: {
          watcherPrincipalId: targetPrincipalId,
          watcherName: await displayNameOf(targetPrincipalId),
        },
      })
    }
    void emitTicketSubscriberAdded(by, ticket, targetPrincipalId, 'manual')
  }
  return { added }
}

/**
 * Remove anyone's watch on a ticket: a teammate's, or the requester's (whose
 * status bell and resolution email ride their row, B18). Removing someone who
 * isn't watching is a clean no-op.
 */
export async function removeTicketWatcher(
  ticketId: TicketId,
  targetPrincipalId: PrincipalId,
  actor: Actor
): Promise<{ removed: boolean }> {
  const ticket = await assertCanManageWatchers(ticketId, actor)
  const reason = await unsubscribeFromTicket(targetPrincipalId, ticketId)
  if (reason) {
    const by = announcedBy(actor, targetPrincipalId)
    if (targetPrincipalId !== by.principalId) {
      recordTicketActivity({
        ticketId,
        principalId: actor.principalId,
        type: 'watcher.removed',
        metadata: {
          watcherPrincipalId: targetPrincipalId,
          watcherName: await displayNameOf(targetPrincipalId),
        },
      })
    }
    void emitTicketSubscriberRemoved(by, ticket, targetPrincipalId, reason)
  }
  return { removed: reason !== null }
}
