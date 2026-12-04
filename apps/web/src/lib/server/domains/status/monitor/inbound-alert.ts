/**
 * Reading an inbound alert: the pure steps between the request and a
 * verdict (status.inbound-alert.ts does the rest).
 *
 * - `readPath`: a JSON Pointer or dotted path into the parsed body, own
 *   properties only, at most `MAX_PATH_SEGMENTS` deep.
 * - `mapInboundAlert`: the monitor's mapping applied to the body: Down, Up,
 *   or nothing (the state field is missing or holds neither list's value),
 *   with the root cause and alert id it carries.
 * - `verifyInboundSignature`: HMAC-SHA256 of the raw body (after the signed
 *   timestamp and a dot, when the monitor wants one) under the shared secret,
 *   as hex, optionally prefixed `sha256=`, compared in constant time;
 *   `inboundTimestampFresh` checks that timestamp against now.
 * - `inboundAlertExcerpt`: the body as stored with a Down: values under keys
 *   that look secret replaced, then cut to 1 KiB.
 * - `InboundRateBudget`: deliveries a token may make, in memory.
 * - `UnknownTokenLimiter`: lookups of tokens that name no monitor, per client
 *   and per workspace, shared by heartbeat pings and inbound alerts; only
 *   misses spend it, so a valid token is not refused for others' guesses.
 */
import { createHmac, timingSafeEqual } from 'node:crypto'
import {
  INBOUND_TIMESTAMP_TOLERANCE_SECONDS,
  type InboundAlertMapping,
} from '@/lib/shared/status-inbound-alert'

export const MAX_PATH_SEGMENTS = 16
/** The longest root cause taken from an alert. */
export const MAX_INBOUND_MESSAGE_CHARS = 300
/** The longest alert id kept. */
export const MAX_INBOUND_ALERT_ID_CHARS = 200
/** The stored body excerpt's cap, in bytes. */
export const INBOUND_EXCERPT_BYTES = 1024

/** The path's segments, or null when it is not a path. */
export function parsePath(path: string): string[] | null {
  const trimmed = path.trim()
  if (!trimmed) return null
  let segments: string[]
  if (trimmed.startsWith('/')) {
    // RFC 6901: ~1 is '/', ~0 is '~'.
    segments = trimmed
      .slice(1)
      .split('/')
      .map((s) => s.replaceAll('~1', '/').replaceAll('~0', '~'))
  } else {
    segments = trimmed.split('.')
    if (segments.some((s) => s === '')) return null
  }
  return segments.length <= MAX_PATH_SEGMENTS ? segments : null
}

/** The value at `path` in `body`, or undefined when there is none. */
export function readPath(body: unknown, path: string): unknown {
  const segments = parsePath(path)
  if (!segments) return undefined
  let at: unknown = body
  for (const segment of segments) {
    if (Array.isArray(at)) {
      if (!/^(0|[1-9][0-9]{0,5})$/.test(segment)) return undefined
      at = at[Number(segment)]
    } else if (at !== null && typeof at === 'object') {
      if (!Object.prototype.hasOwnProperty.call(at, segment)) return undefined
      at = (at as Record<string, unknown>)[segment]
    } else {
      return undefined
    }
  }
  return at
}

/** A scalar as the text it is matched by, or null for anything else. */
function scalarText(value: unknown): string | null {
  if (typeof value === 'string') return value.trim()
  if (typeof value === 'boolean') return value ? 'true' : 'false'
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  return null
}

export interface MappedInboundAlert {
  verdict: 'down' | 'up'
  /** The state field's value, as text. */
  state: string
  message: string | null
  alertId: string | null
}

/**
 * The monitor's mapping applied to a parsed body. Null when the state field
 * is missing or its value is in neither list: the delivery is ignored.
 */
export function mapInboundAlert(
  body: unknown,
  mapping: Pick<
    InboundAlertMapping,
    'statePath' | 'downValues' | 'upValues' | 'messagePath' | 'alertIdPath'
  >
): MappedInboundAlert | null {
  const state = scalarText(readPath(body, mapping.statePath))
  if (state === null) return null
  const lower = state.toLowerCase()
  const has = (values: readonly string[]) => values.some((v) => v.trim().toLowerCase() === lower)
  const verdict = has(mapping.downValues) ? 'down' : has(mapping.upValues) ? 'up' : null
  if (!verdict) return null
  const text = (path: string | null | undefined, max: number) => {
    if (!path) return null
    // One line of plain text: control characters and runs of space collapse.
    const value = scalarText(readPath(body, path))
      ?.replace(/[\u0000-\u001f\u007f\s]+/g, ' ')
      .trim()
    return value ? value.slice(0, max) : null
  }
  return {
    verdict,
    state: state.slice(0, 100),
    message: text(mapping.messagePath, MAX_INBOUND_MESSAGE_CHARS),
    alertId: text(mapping.alertIdPath, MAX_INBOUND_ALERT_ID_CHARS),
  }
}

/**
 * HMAC-SHA256 under `secret`, as hex: of `body`, or of `<timestamp>.<body>`
 * when the alert carries a signed timestamp.
 */
export function signInboundAlert(body: Uint8Array, secret: string, timestamp?: string): string {
  const hmac = createHmac('sha256', secret)
  if (timestamp !== undefined) hmac.update(`${timestamp}.`)
  return hmac.update(body).digest('hex')
}

/** Whether a signed timestamp (Unix seconds) is within the tolerance of `now`. */
export function inboundTimestampFresh(header: string | null, now: number): boolean {
  if (!header || !/^[0-9]{1,12}$/.test(header.trim())) return false
  const sentMs = Number(header.trim()) * 1000
  return Math.abs(now - sentMs) <= INBOUND_TIMESTAMP_TOLERANCE_SECONDS * 1000
}

/** Whether `header` is the body's signature under `secret` (with `timestamp` when signed). */
export function verifyInboundSignature(
  body: Uint8Array,
  secret: string,
  header: string | null,
  timestamp?: string
): boolean {
  if (!header) return false
  const given = header
    .trim()
    .replace(/^sha256=/i, '')
    .toLowerCase()
  if (!/^[0-9a-f]{64}$/.test(given)) return false
  const expected = Buffer.from(signInboundAlert(body, secret, timestamp), 'hex')
  return timingSafeEqual(expected, Buffer.from(given, 'hex'))
}

/** Keys whose values are never stored. */
const SECRET_KEY = /pass|secret|token|auth|key|signature|cookie|credential|session/i
const REDACTED = '[redacted]'

function redact(value: unknown, depth: number): unknown {
  if (depth > MAX_PATH_SEGMENTS) return REDACTED
  if (Array.isArray(value)) return value.slice(0, 50).map((v) => redact(v, depth + 1))
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [key, v] of Object.entries(value)) {
      out[key] = SECRET_KEY.test(key) ? REDACTED : redact(v, depth + 1)
    }
    return out
  }
  return value
}

/** The body as stored with a Down: secret-looking values redacted, then at most 1 KiB. */
export function inboundAlertExcerpt(body: unknown): string {
  const text = JSON.stringify(redact(body, 0)) ?? ''
  const bytes = Buffer.from(text, 'utf8')
  if (bytes.length <= INBOUND_EXCERPT_BYTES) return text
  // Cut on a character boundary.
  return new TextDecoder().decode(bytes.subarray(0, INBOUND_EXCERPT_BYTES)).replace(/�+$/, '')
}

/**
 * Deliveries per token, in this process: a bucket of `capacity` that refills
 * one every `refillMs`. A delivery over the budget is refused, never
 * swallowed, so the sender retries it and an Up right after a Down is not
 * lost. Unknown tokens spend from the same budget, so a flood of guesses
 * costs one read per refill. The oldest buckets are forgotten past
 * `maxEntries`.
 */
export class InboundRateBudget {
  private readonly buckets = new Map<string, { tokens: number; at: number }>()

  constructor(
    private readonly capacity = 10,
    private readonly refillMs = 3_000,
    private readonly maxEntries = 10_000
  ) {}

  /** What `key` holds at `now`. */
  private available(key: string, now: number): number {
    const bucket = this.buckets.get(key)
    return bucket
      ? Math.min(this.capacity, bucket.tokens + Math.max(0, now - bucket.at) / this.refillMs)
      : this.capacity
  }

  /** Whether `key` has a delivery left, spending nothing. */
  has(key: string, now: number): boolean {
    return this.available(key, now) >= 1
  }

  /** Whether `key` has been spent from and not forgotten. */
  knows(key: string): boolean {
    return this.buckets.has(key)
  }

  /** Spend one delivery for `key`; false when it is over the budget. */
  take(key: string, now: number): boolean {
    const tokens = this.available(key, now)
    const allowed = tokens >= 1
    this.buckets.delete(key)
    this.buckets.set(key, { tokens: allowed ? tokens - 1 : tokens, at: now })
    for (const [oldest] of this.buckets) {
      if (this.buckets.size <= this.maxEntries) break
      this.buckets.delete(oldest)
    }
    return allowed
  }

  /** Give back one delivery spent for `key`, up to the capacity. */
  give(key: string, now: number): void {
    const bucket = this.buckets.get(key)
    if (bucket) {
      this.buckets.set(key, {
        tokens: Math.min(this.capacity, this.available(key, now) + 1),
        at: now,
      })
    }
  }

  clear(): void {
    this.buckets.clear()
  }
}

/**
 * Lookups of tokens that turn out to name no monitor, so a flood of guessed
 * tokens costs a bounded number of reads, while a token that names a monitor
 * is never refused because of guesses sent from other addresses.
 *
 * - Per client (by its address): a few lookups of tokens not known to name a
 *   monitor. Each takes its place before the lookup, so guesses sent all at
 *   once are bounded too, and gets it back when the token names a monitor;
 *   only the client's own misses keep it spent.
 * - Per workspace: misses from every client together. While they are spent,
 *   a client that missed lately is refused before the lookup; a client with
 *   no recent miss is still looked up, so a new address costs at most one
 *   read before its own miss shuts it out.
 *
 * A token known to name a monitor is never held back here; its own budget
 * applies. Kept apart from the known tokens' state, so guesses never push a
 * real token's throttle out.
 */
export class UnknownTokenLimiter {
  private readonly byClient: InboundRateBudget
  private readonly byWorkspace: InboundRateBudget
  /** Clients that missed within the time a client's budget takes to refill. */
  private readonly recentMisses: InboundRateBudget

  constructor(
    limits: { perClient: number; perWorkspace: number; refillMs: number } = {
      perClient: 10,
      perWorkspace: 60,
      refillMs: 2_000,
    }
  ) {
    this.byClient = new InboundRateBudget(limits.perClient, limits.refillMs)
    this.byWorkspace = new InboundRateBudget(limits.perWorkspace, limits.refillMs / 10)
    this.recentMisses = new InboundRateBudget(1, limits.refillMs * limits.perClient)
  }

  /**
   * Take the client's place for one lookup of a token not known to name a
   * monitor, before the lookup runs. False when the client's budget is spent,
   * or when the workspace's misses are spent and this client missed lately.
   */
  reserve(from: { client: string; workspace: string }, now: number): boolean {
    if (!this.byClient.has(from.client, now)) return false
    if (!this.byWorkspace.has(from.workspace, now) && !this.recentMisses.has(from.client, now)) {
      return false
    }
    this.byClient.take(from.client, now)
    return true
  }

  /** The lookup found a monitor after all: give the client's place back. */
  refund(from: { client: string; workspace: string }, now: number): void {
    this.byClient.give(from.client, now)
  }

  /**
   * The lookup found no monitor: the client's place stays spent, and the
   * miss counts against its workspace.
   */
  miss(from: { client: string; workspace: string }, now: number): void {
    this.recentMisses.take(from.client, now)
    this.byWorkspace.take(from.workspace, now)
  }

  clear(): void {
    this.byClient.clear()
    this.byWorkspace.clear()
    this.recentMisses.clear()
  }
}
