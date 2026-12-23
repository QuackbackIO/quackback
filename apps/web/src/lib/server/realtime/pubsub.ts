/**
 * Real-time fan-out bus for conversations, on Postgres `LISTEN`/`NOTIFY`
 * (SAAS-HOSTING-STACK.md §7.4).
 *
 * Postgres is the durable source of truth; this layer is fire-and-forget
 * delivery only. A message written on one app replica must reach an SSE
 * connection pinned to another replica. Redis pub/sub did that; `pg_notify`
 * does it now, from the workspace's own database.
 *
 * ## Three differences from the Redis version, all deliberate
 *
 * **One wire channel per database, logical channels inside the payload.**
 * A NOTIFY channel is an identifier capped at 63 bytes, and
 * `conversation:<uuid>` under a workspace prefix does not fit. So every message
 * travels on `quackback_realtime` and names its logical channel in the
 * envelope. Every subscriber on a replica sees its own workspace's whole realtime
 * stream and filters in process — which is what the previous in-process
 * listener registry already did, one level down.
 *
 * **Oversized payloads spill to a row.** `pg_notify` caps a payload at 8000
 * bytes; Redis PUBLISH had no such limit, and a conversation event carrying a
 * long message body can exceed it. Dropping the event would be a message the
 * agent never sees, so it is written to `realtime_overflow` and the NOTIFY
 * carries the row id. Steady state on a normal install is zero rows.
 *
 * **The subscriber connection is direct, and per workspace.** `LISTEN` through a
 * transaction-mode pooler registers and never delivers (§7.3, measured). See
 * `pg-listener.ts` for the connection, and for why it is verified by a real
 * notify round trip rather than by reading `pg_listening_channels()`.
 *
 * ## Workspace isolation
 *
 * Stated three times, on purpose. The in-process registry is keyed by
 * `(workspace namespace, logical channel)`; each workspace's messages arrive on that
 * workspace's own connection to that workspace's own database; and every envelope
 * names its publishing workspace, which `dispatch` refuses if it disagrees with the
 * connection.
 *
 * The third one is not decoration. Without it the whole property rested on the
 * database boundary, and `pubsub.db.test.ts` proved that is not enough: two
 * scopes on one database delivered one workspace's inbox events to the other's
 * subscriber. That configuration is not supposed to exist, which is exactly why
 * nothing else would have caught it.
 */
import { sql, type SQL } from 'drizzle-orm'
import type { ConversationStreamEvent } from '@/lib/shared/conversation/types'
import { db, type Transaction } from '@/lib/server/db'
import { getExecuteRows } from '@/lib/server/utils/execute-rows'
import { currentWorkspaceNamespace } from '../workspaces/workspace-keyed'
import { isPooledTenancy } from '../workspaces/mode'
import { directConnection, onPoolSweep, workspaceLeftFleet } from '../workspaces/pool-cache'
import { openRealtimeListener, type RealtimeListener } from './pg-listener'
import { logger } from '@/lib/server/logger'

const log = logger.child({ component: 'pubsub' })

/**
 * `pg_notify`'s hard limit is 8000 bytes; leave room for the envelope's own
 * braces and key names so the check is on the thing actually sent.
 */
const NOTIFY_PAYLOAD_LIMIT = 7_800

/** How long an overflow row is readable before the sweeper reclaims it. */
const OVERFLOW_TTL_SECONDS = 60

/**
 * Wire envelope. `t` is the publishing workspace, `c` the logical channel, `p` the
 * payload inline, `o` the id of an overflow row when the payload was too large.
 *
 * `t` is the second, independent statement of the workspace — the same redundancy
 * `kv_store.workspace_key` carries next to the database boundary, and it is here
 * because the first version of this file did NOT have it. With isolation resting
 * on the database boundary alone, two scopes sharing one database (a
 * single-workspace install, a misconfigured registry record, a test) delivered one
 * workspace's inbox events to the other's subscriber. Measured, not imagined:
 * `pubsub.db.test.ts`'s cross-workspace case failed before this field existed.
 *
 * `s` is opaque metadata handed to handlers beside the payload, never merged
 * into it, and kept inline when `p` spills to a row. Only the inbox publish
 * sets it (its scope envelope, inbox-envelope.ts), and the inbox stream
 * narrows it.
 */
interface Envelope {
  t: string
  c: string
  p?: unknown
  o?: string
  s?: unknown
}

type Handler = (message: string, meta?: unknown) => void

interface Subscription {
  handlers: Set<Handler>
  received: number
  lastReply: number
}

/**
 * `(workspaceNamespace, logical channel)` -> handlers and their receipt order.
 *
 * A plain Map rather than a `WorkspaceKeyedCache`: that class is a bounded LRU, and
 * evicting a live SSE stream's handler because 5,000 other entries arrived would
 * silently stop delivering to a connection that is still open. Bounded by the
 * number of live SSE streams on this replica, which is bounded by the
 * connection limiter in `realtime/stream-connection-limit.ts`.
 */
const listeners = new Map<string, Subscription>()

interface WorkspaceConnection {
  listener: RealtimeListener
  /** Number of registered handlers across all of this workspace's channels. */
  refs: number
  /** When it was opened, so a departure is judged against a later directory pull. */
  openedAt: number
}

/**
 * Workspace namespace -> its dedicated LISTEN connection. Same reasoning as
 * `listeners`: an LRU here would close a connection out from under live
 * streams. Entries are removed when the last handler for that workspace leaves.
 */
const connections = new Map<string, WorkspaceConnection>()

/** In-flight opens, so N concurrent subscribes share one connection. */
const opening = new Map<string, Promise<WorkspaceConnection>>()

function registryKey(namespace: string, channel: string): string {
  // NUL cannot occur in a workspace id or a channel name, so no two pairs can
  // compose to the same string. Same reasoning as `WorkspaceKeyedCache.SEPARATOR`.
  return `${namespace}\u0000${channel}`
}

function dispatch(namespace: string, listener: RealtimeListener, raw: string): void {
  // Delivery-check probes share the channel and are not envelopes.
  if (raw.startsWith('__verify__')) return
  let envelope: Envelope
  try {
    envelope = JSON.parse(raw) as Envelope
  } catch (err) {
    log.warn({ err }, 'undecodable realtime payload')
    return
  }
  if (typeof envelope.c !== 'string') return

  // The connection's own workspace is the authority. A message that names a
  // different one arrived on a database this workspace should not be sharing, and
  // delivering it would put another workspace's conversation on this agent's
  // inbox stream. Refuse loudly rather than filter quietly.
  if (envelope.t !== namespace) {
    log.error(
      { expected: namespace, received: envelope.t, channel: envelope.c },
      'refusing a realtime message published under a different workspace'
    )
    return
  }

  const subscription = listeners.get(registryKey(namespace, envelope.c))
  if (!subscription || subscription.handlers.size === 0) return

  // A large preview may still be loading when an inline reply arrives.
  // Only compare receipt order within this live workspace and channel.
  const order = ++subscription.received
  const deliver = (payload: unknown) => {
    if (envelope.c.startsWith('conversation:')) {
      const event = payload as ConversationStreamEvent | null
      if (
        order < subscription.lastReply &&
        (event?.kind === 'assistant_delta' || event?.kind === 'assistant_activity')
      )
        return
      if (
        event?.kind === 'message' &&
        (event.message?.senderType === 'agent' ||
          event.message?.systemEvent?.kind === 'assistant_handoff')
      ) {
        subscription.lastReply = Math.max(subscription.lastReply, order)
      }
    }
    emit(subscription.handlers, JSON.stringify(payload ?? null), envelope.s)
  }

  if (typeof envelope.o === 'string') {
    // Oversized: the body is in a row, read back on the listener's own
    // connection. Several replicas may each need it, so the reader must not
    // delete it — the sweeper reclaims it.
    void listener
      .fetchOverflow(namespace, envelope.o)
      .then((body) => {
        if (body === null) return
        deliver(body)
      })
      .catch((err) => log.warn({ err }, 'overflow fetch failed'))
    return
  }

  deliver(envelope.p)
}

function emit(handlers: Set<Handler>, message: string, meta?: unknown): void {
  for (const fn of handlers) {
    try {
      fn(message, meta)
    } catch (err) {
      log.error({ err }, 'listener threw')
    }
  }
}

/**
 * One notify round trip after a listener first connects. Behind a
 * transaction-mode pooler `LISTEN` is accepted and nothing is delivered, so
 * without this check realtime goes quiet with no signal. Never throws: a
 * failed check must not take down the subscribe that triggered it.
 */
async function checkDelivery(namespace: string, listener: RealtimeListener): Promise<void> {
  let ok: boolean
  try {
    ok = await listener.verify()
  } catch (err) {
    // The probe itself failed (outage, connection limit), so nothing is known
    // about delivery and the pooler diagnosis would be a guess.
    log.warn({ err, workspace: namespace }, 'realtime delivery check could not run')
    return
  }
  if (ok) return
  // The remedy differs by tenancy: a single-workspace install is told which
  // variable to change, a pooled one which registry field, by workspace id and
  // never by URL.
  const remedy = isPooledTenancy()
    ? `the direct database URL registered for workspace ${namespace} must be a direct or ` +
      'session-mode connection'
    : 'DATABASE_URL must be a direct or session-mode connection'
  log.error(
    { workspace: namespace },
    'realtime notifications are not being delivered. Realtime uses Postgres LISTEN/NOTIFY, ' +
      `so ${remedy}, not a transaction-mode pooler (for example PgBouncer in transaction mode).`
  )
}

async function acquireConnection(namespace: string): Promise<WorkspaceConnection> {
  const existing = connections.get(namespace)
  if (existing) {
    existing.refs += 1
    return existing
  }
  const inFlight = opening.get(namespace)
  if (inFlight) {
    const conn = await inFlight
    conn.refs += 1
    return conn
  }

  const promise = (async () => {
    const openedAt = Date.now()
    const { url, password } = await directConnection()
    // `dispatch` needs the listener to read overflow rows back on its own
    // connection, and the listener needs `onPayload` to construct. The box
    // closes the cycle without a partially-initialised binding.
    const box: { listener: RealtimeListener | null } = { listener: null }
    const listener = await openRealtimeListener({
      directUrl: url,
      password,
      label: namespace,
      onPayload: (raw) => {
        if (box.listener) dispatch(namespace, box.listener, raw)
      },
    })
    box.listener = listener
    const conn: WorkspaceConnection = { listener, refs: 0, openedAt }
    connections.set(namespace, conn)
    void checkDelivery(namespace, listener)
    return conn
  })()

  opening.set(namespace, promise)
  try {
    const conn = await promise
    conn.refs += 1
    return conn
  } finally {
    opening.delete(namespace)
  }
}

/**
 * Drop one reference to the connection a subscribe() acquired. By identity,
 * not by workspace: once a departure has closed that connection, a newer one
 * for the same workspace may be registered, and an old stream's unsubscribe
 * must not count against it.
 */
async function releaseConnection(namespace: string, conn: WorkspaceConnection): Promise<void> {
  conn.refs -= 1
  if (conn.refs > 0) return
  if (connections.get(namespace) !== conn) return // already closed on departure
  connections.delete(namespace)
  await conn.listener.close().catch((err) => log.warn({ err }, 'listener close failed'))
}

/**
 * Subscribe to one or more channels. The handler is invoked with the raw
 * string payload for every published message on any of those channels, and
 * the opaque metadata when the publisher set one.
 * Returns an async unsubscribe function that removes this handler and drops
 * the underlying connection once no listeners remain for the workspace.
 *
 * The workspace namespace is captured HERE, while the request scope that named it
 * is still open — an SSE stream outlives that scope by minutes, so a namespace
 * read at delivery time would read whatever request happened to be in flight.
 */
export async function subscribe(
  channels: string[],
  onMessage: (channel: string, message: string, meta?: unknown) => void
): Promise<() => Promise<void>> {
  const namespace = currentWorkspaceNamespace()
  // A presence-only stream subscribes to no logical channels. Opening a
  // session-mode LISTEN for it would pin the tenant compute for the life of
  // a heartbeat. The connection is acquired only when there is something to hear.
  const needsListener = channels.length > 0
  const conn = needsListener ? await acquireConnection(namespace) : null

  const registered: Array<{ key: string; fn: Handler }> = []
  for (const channel of channels) {
    const key = registryKey(namespace, channel)
    // The handler is told the logical name it asked for.
    const fn: Handler = (message, meta) => onMessage(channel, message, meta)
    let subscription = listeners.get(key)
    if (!subscription) {
      subscription = { handlers: new Set(), received: 0, lastReply: 0 }
      listeners.set(key, subscription)
    }
    subscription.handlers.add(fn)
    registered.push({ key, fn })
  }

  // One connection reference per subscribe() call, released once on unsubscribe,
  // so a caller that subscribes to three channels does not have to unsubscribe
  // three times for the connection to close.
  let released = false
  return async () => {
    for (const { key, fn } of registered) {
      const subscription = listeners.get(key)
      if (!subscription) continue
      subscription.handlers.delete(fn)
      if (subscription.handlers.size === 0) listeners.delete(key)
    }
    if (released) return
    released = true
    if (conn) await releaseConnection(namespace, conn)
  }
}

/**
 * Publish a payload to a channel. Fire-and-forget: a delivery failure must
 * never break the write that triggered it (the message is already committed
 * to Postgres).
 *
 * Not awaited by callers, so the promise is swallowed here rather than left to
 * become an unhandled rejection.
 */
export function publish(channel: string, payload: unknown): void {
  void publishAsync(channel, payload).catch((err) => log.warn({ err, channel }, 'publish failed'))
}

/**
 * The awaitable form, for tests and for callers that want back-pressure or
 * ordering. `meta` is set only by the inbox publish (inbox-publish.ts).
 */
export async function publishAsync(
  channel: string,
  payload: unknown,
  meta?: unknown,
  onlyIf?: SQL,
  executor: Pick<Transaction, 'execute'> = db
): Promise<boolean> {
  const namespace = currentWorkspaceNamespace()
  const withMeta = meta === undefined ? {} : { s: meta }
  const inline = JSON.stringify({
    t: namespace,
    c: channel,
    p: payload,
    ...withMeta,
  } satisfies Envelope)
  // For a preview the caller holds a shared conversation lock. Check
  // its audience here, on the connection that will send the frame.
  const where = onlyIf ? sql`WHERE ${onlyIf}` : sql``
  const notify = async (frame: string) => {
    const result = await executor.execute(
      sql`SELECT pg_notify(${'quackback_realtime'}, ${frame}) ${where}`
    )
    return !onlyIf || getExecuteRows(result).length > 0
  }
  if (Buffer.byteLength(inline, 'utf8') <= NOTIFY_PAYLOAD_LIMIT) return notify(inline)

  const result = await executor.execute(sql`
    INSERT INTO realtime_overflow (workspace_key, channel, payload, expires_at)
    SELECT
      ${namespace},
      ${channel},
      ${JSON.stringify(payload ?? null)}::jsonb,
      now() + make_interval(secs => ${OVERFLOW_TTL_SECONDS})
    ${where}
    RETURNING id
  `)
  const rows = getExecuteRows<{ id: string | number | bigint }>(result)
  const id = rows[0]?.id
  if (id === undefined && onlyIf) return false
  if (id === undefined) throw new Error('realtime overflow insert returned no id')
  const envelope = JSON.stringify({
    t: namespace,
    c: channel,
    o: String(id),
    ...withMeta,
  } satisfies Envelope)
  return notify(envelope)
}

/**
 * Close the LISTEN connection of any workspace this fleet no longer serves,
 * live streams or not: they would otherwise hold a connection to a database
 * another fleet now owns. Runs after each pool sweep. A stream left behind
 * hears nothing more; its unsubscribe finds no connection and returns.
 */
export async function closeDepartedConnections(): Promise<void> {
  for (const [namespace, conn] of [...connections]) {
    if (!workspaceLeftFleet(namespace, conn.openedAt)) continue
    connections.delete(namespace)
    log.info({ workspace: namespace }, 'closing realtime connection: workspace left this fleet')
    await conn.listener.close().catch((err) => log.warn({ err }, 'listener close failed'))
  }
}
onPoolSweep(closeDepartedConnections)

/** Drain every listener connection on graceful shutdown. */
export async function closeSubscriber(): Promise<void> {
  const open = [...connections.values()]
  connections.clear()
  listeners.clear()
  await Promise.all(open.map((c) => c.listener.close().catch(() => {})))
}

/**
 * Test seam: how many dedicated LISTEN connections this process currently
 * holds. Exported so the connection-lifecycle test observes the real registry
 * rather than reconstructing it.
 */
export function openListenerCount(): number {
  return connections.size
}
