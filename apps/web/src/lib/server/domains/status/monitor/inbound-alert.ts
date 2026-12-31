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
 * - `UnknownTokenLimiter`: tokens that name no monitor, per client, shared by
 *   heartbeat pings and inbound alerts.
 */
import { createHmac, timingSafeEqual } from 'node:crypto'
import { INBOUND_TIMESTAMP_TOLERANCE_SECONDS } from '@/lib/shared/status-inbound-alert'
import { MAX_PATH_SEGMENTS } from '@/lib/shared/status-inbound-mapping'

export * from '@/lib/shared/status-inbound-mapping'

/** The stored body excerpt's cap, in bytes. */
export const INBOUND_EXCERPT_BYTES = 1024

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
 * lost. The oldest buckets are forgotten past `maxEntries`.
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

  clear(): void {
    this.buckets.clear()
  }
}

/**
 * Tokens that name no monitor, per client (by its address): a client that
 * sends more than a few is answered "slow down" rather than "not found" until
 * it refills. Shared by heartbeat pings and inbound alerts. It guards no
 * reads (a token not in `PushTokenSet` is refused without one) and is spent
 * only by misses, so a token that names a monitor is never held back here.
 */
export class UnknownTokenLimiter {
  private readonly byClient: InboundRateBudget

  constructor(
    limits: { perClient: number; refillMs: number } = { perClient: 10, refillMs: 2_000 }
  ) {
    this.byClient = new InboundRateBudget(limits.perClient, limits.refillMs)
  }

  /** Count one token that named no monitor; false when the client is over its budget. */
  miss(client: string, now: number): boolean {
    return this.byClient.take(client, now)
  }

  clear(): void {
    this.byClient.clear()
  }
}
