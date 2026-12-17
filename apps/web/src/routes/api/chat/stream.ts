import { createFileRoute } from '@tanstack/react-router'
import { db, eq, conversations, principal } from '@/lib/server/db'
import type { ConversationId, PrincipalId, TicketId } from '@quackback/ids'
import { auth } from '@/lib/server/auth'
import { verifyStreamToken } from '@/lib/server/realtime/stream-token'
import {
  conversationChannel,
  CONVERSATION_INBOX_CHANNEL,
  ticketChannel,
  parseConversationFrame,
  isOwnTyping,
  type ParsedConversationFrame,
} from '@/lib/server/realtime/conversation-channels'
import { subscribe } from '@/lib/server/realtime/pubsub'
import {
  createInboxScopeGate,
  type InboxScopeGate,
  type InboxScopeLoad,
} from '@/lib/server/realtime/inbox-scope-gate'
import { inboxScopeChannel } from '@/lib/server/realtime/inbox-scope-invalidate'
import { teamIdsForPrincipal } from '@/lib/server/domains/teams'
import { markPresent, refreshPresence, clearPresence } from '@/lib/server/realtime/presence'
import { readActivitySnapshot } from '@/lib/server/domains/assistant/assistant-activity-snapshot'
import { assertConversationVisible } from '@/lib/server/domains/conversation/conversation-visibility'
import { assertTicketVisible } from '@/lib/server/domains/tickets/ticket.service'
import { NotFoundError } from '@/lib/shared/errors'
import { isTeamMember, toSessionScope, type SessionScope } from '@/lib/shared/roles'
import { listMissedMessagesForBackfill } from '@/lib/server/domains/conversation/conversation.query'
import { normalizePrincipalType } from '@/lib/server/functions/auth-helpers'
import { permissionsForPrincipal } from '@/lib/server/policy/permissions'
import type { Actor } from '@/lib/server/policy/types'
import type { PermissionKey } from '@/lib/shared/permissions'
import type { Role } from '@/lib/shared/roles'
import { createSseStream, SSE_RESPONSE_HEADERS } from '@/lib/server/utils/sse'
import { streamLimiter } from '@/lib/server/realtime/stream-connection-limit'
import { startStreamHeartbeat } from '@/lib/server/realtime/stream-heartbeat'
import { getClientIp } from '@/lib/server/domains/api/rate-limit'
import { getWorkspaceScope, runWithWorkspaceScope } from '@/lib/server/workspaces/workspace-context'
import { withWorkspaceScopeById } from '@/lib/server/workspaces/fleet'
import { isPooledTenancy } from '@/lib/server/workspaces/mode'
import { logger } from '@/lib/server/logger'
import { isPausedTeamSeat } from '@/lib/server/domains/plan-limits/plan-limits.seats'

const log = logger.child({ component: 'chat-stream' })

interface StreamPrincipal {
  principalId: PrincipalId
  role: string
  type: string
  /** How the principal was authenticated: a minted token (portal access already
   *  enforced at mint) vs a raw session cookie (must be re-gated here). */
  via: 'token' | 'session'
  /** Bound audience; non-dashboard tokens and sessions are portal-tier here. */
  scope: SessionScope
  /** A paused seat (the plan has fewer team seats than members): portal-tier too. */
  paused: boolean
}

/** Resolve the principal for a stream from a signed token (widget) or the
 * session cookie / Bearer header (admin + identified portal). */
async function resolveStreamPrincipal(request: Request): Promise<StreamPrincipal | null> {
  const url = new URL(request.url)
  const token = url.searchParams.get('token')
  // A request that brings a stream token is authenticated by that token
  // alone. An invalid or expired one is refused rather than falling back to
  // the session cookie, which a widget frame's request also carries when its
  // embedder is same-site; the client mints a fresh token and reconnects.
  if (token !== null) {
    const tokenPrincipal = verifyStreamToken(token)
    if (!tokenPrincipal) return null
    const row = await db.query.principal.findFirst({
      where: eq(principal.id, tokenPrincipal.principalId),
    })
    if (row) {
      const paused = await isPausedTeamSeat(row)
      return {
        principalId: row.id,
        role: paused ? 'user' : row.role,
        type: row.type,
        via: 'token',
        scope: tokenPrincipal.scope,
        paused,
      }
    }
    return null
  }

  const session = await auth.api.getSession({ headers: request.headers })
  if (!session?.user) return null
  const row = await db.query.principal.findFirst({
    where: eq(principal.userId, session.user.id as never),
  })
  if (!row) return null
  const paused = await isPausedTeamSeat(row)
  return {
    principalId: row.id,
    role: paused ? 'user' : row.role,
    type: row.type,
    via: 'session',
    scope: toSessionScope(session.session.scope),
    paused,
  }
}

/** Frame a raw pub/sub payload as a named SSE event (id carried for message
 *  events so reconnect backfill can resume). Takes the already-parsed frame so
 *  the subscribe callback parses each payload once; an unparseable (null)
 *  frame passes through as a generic message. Pure — hoisted so it isn't
 *  re-created per connection. */
function formatFrame(
  message: string,
  parsed: ParsedConversationFrame
): { id?: string; frame: string } {
  const eventName = parsed?.kind ?? 'message'
  const id = parsed?.kind === 'message' ? parsed.message?.id : undefined
  return {
    id,
    frame: `${id ? `id: ${id}\n` : ''}event: ${eventName}\ndata: ${message}\n\n`,
  }
}

/**
 * Read a teammate's inbox scope afresh for the stream's cache: their view keys
 * and team ids, or `'not-teammate'` when they have left the team (or the row
 * is gone), which closes the stream.
 */
async function loadInboxScope(principalId: PrincipalId): Promise<InboxScopeLoad> {
  const row = await db.query.principal.findFirst({ where: eq(principal.id, principalId) })
  if (!row || !isTeamMember(row.role)) return 'not-teammate'
  const [permissions, teamIds] = await Promise.all([
    permissionsForPrincipal(principalId, row.role as Role),
    teamIdsForPrincipal(principalId),
  ])
  return { permissions, teamIds }
}

export const Route = createFileRoute('/api/chat/stream')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const url = new URL(request.url)
        const scope = url.searchParams.get('scope') // 'inbox' for agents
        const conversationIdParam = url.searchParams.get('conversationId')
        const ticketIdParam = url.searchParams.get('ticketId')

        const me = await resolveStreamPrincipal(request)
        if (!me) {
          return new Response('Unauthorized', { status: 401 })
        }
        // A non-dashboard audience is portal-tier regardless of principal role.
        const effectiveRole = me.scope !== 'dashboard' ? 'user' : me.role

        // Feature-flag gate: stop streams when the relevant surface is off (a
        // token may have been minted before the flag flipped). Portal access
        // for visitors was enforced when the stream token was minted. A ticket
        // stream is its own surface (support tickets), independent of the
        // messenger/portal-support conversation surfaces `isConversationsEnabled`
        // covers — so it passes when EITHER is on, not gated behind
        // conversations being enabled too.
        const { isConversationsEnabledFor, isSupportTicketsEnabled } =
          await import('@/lib/server/domains/settings/settings.support')
        if (ticketIdParam) {
          if (!(
            (await isSupportTicketsEnabled()) || (await isConversationsEnabledFor(me.principalId))
          )) {
            return new Response('Not found', { status: 404 })
          }
        } else if (!(await isConversationsEnabledFor(me.principalId))) {
          return new Response('Not found', { status: 404 })
        }

        // The actor carries the principal's assignment-derived permissions, as
        // every other request path does. Non-dashboard audiences never carry
        // team authority: the set is empty, not resolved, because a teammate's
        // assignments would otherwise ride their widget or portal stream.
        const permissions: ReadonlySet<PermissionKey> =
          me.scope === 'dashboard' && !me.paused
            ? await permissionsForPrincipal(me.principalId, me.role as Role)
            : new Set()
        const wantsInboxScope = scope === 'inbox' && isTeamMember(effectiveRole)
        const actor: Actor = {
          principalId: me.principalId,
          role: (effectiveRole as Actor['role']) ?? null,
          principalType: normalizePrincipalType(me.type),
          segmentIds: new Set(),
          permissions,
        }

        // Resolve which channel(s) to subscribe to, authorizing FIRST.
        const channels: string[] = []
        let backfillConversationId: ConversationId | null = null
        // Set when the caller follows a shared ticket thread as a participant
        // (not its visitor or a teammate): their access is re-checked each beat.
        let sharedThreadAccess: {
          conversation: { id: ConversationId; visitorPrincipalId: PrincipalId }
          actor: typeof actor
        } | null = null

        if (scope === 'inbox') {
          if (!isTeamMember(effectiveRole)) {
            return new Response('Forbidden', { status: 403 })
          }
          // The inbox channel carries every item; the principal's own channel
          // says when their role or teams change.
          channels.push(CONVERSATION_INBOX_CHANNEL, inboxScopeChannel(me.principalId))
        } else if (scope === 'presence') {
          // App-wide agent presence: any admin page keeps a team member marked
          // online for routing. Heartbeat only — no channel subscription.
          if (!isTeamMember(effectiveRole)) {
            return new Response('Forbidden', { status: 403 })
          }
        } else if (conversationIdParam) {
          const conversationId = conversationIdParam as ConversationId
          // A cookie-authed (non-token) visitor bypassed the mint-time portal
          // gate, so re-check portal access here. Token streams were already
          // gated at mint; team members reach chat from the admin inbox.
          if (me.via === 'session' && !isTeamMember(effectiveRole)) {
            const { resolvePortalAccessForRequest } =
              await import('@/lib/server/functions/portal-access')
            const access = await resolvePortalAccessForRequest()
            if (!access.granted) {
              return new Response('Not found', { status: 404 })
            }
          }
          // The visitor who owns it, or a teammate whose scope holds it. Any
          // other caller gets 404, never 403, so existence never leaks.
          try {
            await assertConversationVisible(conversationId, actor)
          } catch (err) {
            if (!(err instanceof NotFoundError)) throw err
            // A customer the paired ticket was shared with may follow the
            // thread too; their access is re-checked on every heartbeat, so
            // taking them off the ticket closes a stream they already hold.
            const conversation = await db.query.conversations.findFirst({
              where: eq(conversations.id, conversationId),
            })
            const { isSharedTicketParticipant } =
              await import('@/lib/server/domains/conversation/conversation.service')
            if (!conversation || !(await isSharedTicketParticipant(conversation, actor))) {
              return new Response('Not found', { status: 404 })
            }
            sharedThreadAccess = { conversation, actor }
          }
          channels.push(conversationChannel(conversationId))
          backfillConversationId = conversationId
        } else if (ticketIdParam) {
          // Team-member-only in this phase (unified inbox §3.2, M3) — there is
          // no requester-facing ticket stream yet, so unlike conversationId
          // above there's no visitor/portal branch to re-gate.
          if (!isTeamMember(effectiveRole)) {
            return new Response('Forbidden', { status: 403 })
          }
          const ticketId = ticketIdParam as TicketId
          // Existence + visibility in one call (the tickets domain's own
          // chokepoint) — 404, never 403, so a team member without
          // ticket.view on THIS ticket can't probe ids.
          try {
            await assertTicketVisible(ticketId, actor)
          } catch (err) {
            if (err instanceof NotFoundError) {
              return new Response('Not found', { status: 404 })
            }
            throw err
          }
          // No backfill yet for a ticket's own stream (no ticket-thread analogue
          // of findBackfillCursor) — a reconnect just resumes live, same as the
          // inbox/presence scopes. Follow-up if ticket-detail reconnect
          // resilience is needed later.
          channels.push(ticketChannel(ticketId))
        } else {
          return new Response('Bad request', { status: 400 })
        }

        // Last gate: reserve a concurrency slot (global + per-IP). Atomic
        // check-and-hold, released by cleanup on every teardown path. An
        // 'unknown' IP (unproxied host) is passed as undefined so a shared
        // bucket can't false-positive real visitors — the global cap still
        // bounds them.
        const clientIp = getClientIp(request.headers)
        const slot = streamLimiter.acquire(clientIp === 'unknown' ? undefined : clientIp)
        if (!slot.ok) {
          return new Response('Too many streams', { status: 503 })
        }

        const isAgentStream = scope === 'inbox' || scope === 'presence'
        // Unique per stream so presence is tracked per-connection in the shared
        // Postgres presence store (cross-replica), not by a per-process count.
        const streamId = crypto.randomUUID()
        const lastEventId = request.headers.get('last-event-id')

        // Resources are torn down by a single idempotent cleanup. They're
        // declared up front and assigned as acquired so cleanup is correct
        // even if the setup below throws partway, and so an abort that races
        // its awaits still releases everything. The SSE writer owns the
        // closed guard (a failed enqueue silences further sends); teardown
        // keys off its own flag (else a dropped client would leak the
        // heartbeat + presence).
        let cleanup: () => Promise<void> = async () => {}
        const sse = createSseStream({ onCancel: () => cleanup() })
        let cleanedUp = false
        let presenceMarked = false
        let heartbeat: { stop: () => void } | null = null
        let unsubscribe: (() => Promise<void>) | null = null

        // The abort listener and the stream's cancel hook are invoked by the
        // runtime, outside the request's AsyncLocalStorage context, so under
        // pooled tenancy `clearPresence` (and the requeue behind it) would run
        // with no workspace scope and throw. Capture the scope now and re-enter
        // it for teardown — the same pattern the auth stash sweeps use.
        const workspaceScope = getWorkspaceScope()
        // The captured scope's pool does not live as long as the stream: under
        // pooled tenancy the pool cache ends a pool that has gone unused, or that
        // its LRU cap pushes out, and a stream checks out only once. So presence
        // writes and inbox scope reloads after start re-acquire the workspace by
        // key, which replaces an evicted pool. A single-workspace install runs
        // them as they are.
        const pooledWorkspaceKey =
          workspaceScope && isPooledTenancy() ? workspaceScope.workspace.workspaceKey : null
        const withLivePool = async (body: () => Promise<void>): Promise<void> => {
          if (!pooledWorkspaceKey) return body()
          try {
            await withWorkspaceScopeById(pooledWorkspaceKey, 'request', body)
          } catch (err) {
            log.warn(
              { err, stream_id: streamId, workspace_key: pooledWorkspaceKey },
              'chat stream work on the workspace pool failed'
            )
          }
        }
        const teardown = async () => {
          if (cleanedUp) return
          cleanedUp = true
          heartbeat?.stop()
          heartbeat = null
          sse.close()
          if (unsubscribe) {
            try {
              await unsubscribe()
            } catch {
              /* ignore */
            }
          }
          if (presenceMarked) {
            await withLivePool(async () => {
              const wentOffline = await clearPresence(me.principalId, streamId, isAgentStream)
              // When an inbox agent's last stream closes cluster-wide, return
              // their unanswered conversations to the queue so they aren't
              // stranded, while routing is on (the requeue checks). wentOffline
              // reads the shared presence store, so an agent still live on
              // another replica is not treated as offline.
              if (wentOffline && isAgentStream) {
                const { requeueUnansweredOnAgentOffline } =
                  await import('@/lib/server/domains/conversation/conversation.service')
                await requeueUnansweredOnAgentOffline(me.principalId)
              }
            })
          }
          slot.release()
        }
        cleanup = () =>
          workspaceScope ? runWithWorkspaceScope(workspaceScope, teardown) : teardown()

        const run = async () => {
          try {
            // Open comment + initial retry hint.
            sse.sendRaw(`retry: 3000\n\n`)
            sse.sendRaw(`: connected\n\n`)

            await markPresent(me.principalId, streamId, isAgentStream)
            presenceMarked = true

            // Subscribe BEFORE backfilling so a message committed in the
            // window between the backfill query and the subscribe can't be
            // dropped. Live events are buffered until backfill finishes, then
            // flushed in order (deduped against what backfill already sent).
            const sentMessageIds = new Set<string>()
            let backfilling = Boolean(backfillConversationId && lastEventId)
            const liveBuffer: Array<{ id?: string; frame: string }> = []

            const deliver = (message: string, event: ParsedConversationFrame) => {
              const { id, frame } = formatFrame(message, event)
              if (backfilling) {
                liveBuffer.push({ id, frame })
                return
              }
              if (id) sentMessageIds.add(id)
              sse.sendRaw(frame)
            }

            // Parse once, after any gate, so a frame outside this teammate's
            // scope is never parsed. Never echo a subscriber's own typing back
            // to them, on any surface: clients can treat every typing event
            // they receive as someone else's.
            const deliverParsed = (message: string) => {
              const event = parseConversationFrame(message)
              if (isOwnTyping(event, me.principalId)) return
              deliver(message, event)
            }

            // The inbox carries every item in the workspace; the gate passes on
            // only what this teammate's scope holds (inbox-scope-gate.ts).
            // It starts stale: a role or team change committed after the
            // reads above but before the subscribe below sends a signal no one
            // hears, so the first inbox frame waits for a reload that runs
            // after the subscribe (and is dropped if that reload fails).
            const gate: InboxScopeGate | null = wantsInboxScope
              ? createInboxScopeGate({
                  actor,
                  teamIds: new Set(),
                  startStale: true,
                  load: () => loadInboxScope(me.principalId),
                  runReload: withLivePool,
                  forward: (message) => deliverParsed(message),
                  sendEvent: (name, data) =>
                    sse.sendRaw(`event: ${name}\ndata: ${JSON.stringify(data)}\n\n`),
                  close: () => void cleanup(),
                })
              : null
            const scopeChannel = inboxScopeChannel(me.principalId)

            const unsub = await subscribe(channels, (channel, message, meta) => {
              if (gate && channel === scopeChannel) {
                gate.onScopeChanged()
                return
              }
              // Only the inbox channel is filtered; a conversation or ticket
              // channel was authorized for its one item at connect.
              if (gate && channel === CONVERSATION_INBOX_CHANNEL) {
                gate.onInboxFrame(message, meta)
                return
              }
              deliverParsed(message)
            })
            // If the client aborted while subscribe() was in flight, cleanup
            // already ran (with unsubscribe still null) — release this orphan
            // subscription immediately instead of leaking it.
            if (sse.isClosed()) {
              await unsub()
              return
            }
            unsubscribe = unsub

            // Replay Quackback AI's in-flight activity trace, if any: a subscriber
            // connecting mid-turn (most visibly a brand-new conversation,
            // where the stream opens after the turn already started) would
            // otherwise miss every "thinking" / "searching" frame published
            // before it subscribed. Kicked off AFTER subscribing (no gap) but
            // awaited past the backfill below so the snapshot read overlaps the
            // backfill round trips; sent before the live-buffer flush so an activity
            // frame that arrived during backfill is flushed after it and wins.
            // Only for a conversation-scoped stream — the trace is never
            // inbox-wide.
            const activitySnapshot = backfillConversationId
              ? readActivitySnapshot(backfillConversationId)
              : null

            // Backfill messages the client missed while disconnected (see
            // listMissedMessagesForBackfill for the audience and keyset rules).
            // A backfill failure must not tear down the live stream, so it's
            // isolated in its own try/catch.
            if (backfillConversationId && lastEventId) {
              try {
                // Scoped to the authorized conversation: a Last-Event-ID
                // from elsewhere must not shift the backfill window.
                const missed = await listMissedMessagesForBackfill(
                  backfillConversationId,
                  lastEventId,
                  { includeInternal: isTeamMember(effectiveRole) }
                )
                for (const dto of missed) {
                  sentMessageIds.add(dto.id)
                  sse.send(
                    'message',
                    { kind: 'message', conversationId: dto.conversationId, message: dto },
                    dto.id
                  )
                }
              } catch (err) {
                log.warn({ err }, 'chat stream backfill failed')
              }
            }

            const snapshot = activitySnapshot ? await activitySnapshot : null
            if (snapshot) {
              const json = JSON.stringify(snapshot)
              const { frame } = formatFrame(json, parseConversationFrame(json))
              sse.sendRaw(frame)
            }

            // Flush live events buffered during backfill, skipping any message
            // already delivered by the backfill.
            backfilling = false
            for (const { id, frame } of liveBuffer) {
              if (id && sentMessageIds.has(id)) continue
              if (id) sentMessageIds.add(id)
              sse.sendRaw(frame)
            }

            // Presence writes (and, for channel subscribers, a session-mode
            // LISTEN) pin the tenant compute. An abandoned tab that never
            // aborts the request would otherwise poll forever; the heartbeat
            // times out when pings stop being consumed.
            heartbeat = startStreamHeartbeat({
              sendPing: () => {
                if (request.signal.aborted || sse.isClosed()) return 'closed'
                return sse.heartbeatPing()
              },
              onAlive: () => {
                void withLivePool(() => refreshPresence(me.principalId, streamId, isAgentStream))
                if (sharedThreadAccess) {
                  const { conversation, actor } = sharedThreadAccess
                  void withLivePool(async () => {
                    const { isSharedTicketParticipant } =
                      await import('@/lib/server/domains/conversation/conversation.service')
                    if (!(await isSharedTicketParticipant(conversation, actor))) {
                      log.info(
                        { stream_id: streamId },
                        'shared ticket access ended, closing stream'
                      )
                      await cleanup()
                    }
                  })
                }
              },
              onTimeout: () => {
                log.info({ stream_id: streamId }, 'chat stream heartbeat timed out — tearing down')
                void cleanup()
              },
            })

            // A late abort (during the awaits above) must still tear down.
            if (request.signal.aborted) await cleanup()
          } catch (err) {
            log.warn({ err }, 'chat stream start failed')
            await cleanup()
          }
        }

        // The runtime aborts the request signal on client disconnect.
        // addEventListener does NOT fire for an already-aborted signal, so
        // also check it up front (the client may drop during run()'s awaits).
        request.signal.addEventListener('abort', () => void cleanup())
        if (request.signal.aborted) {
          await cleanup()
        } else {
          void run()
        }

        return new Response(sse.stream, {
          headers: { ...SSE_RESPONSE_HEADERS, Connection: 'keep-alive' },
        })
      },
    },
  },
})
