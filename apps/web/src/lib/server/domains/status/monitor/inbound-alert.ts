/**
 * Reading an inbound alert: the pure steps between the request and a
 * verdict (status.inbound-alert.ts does the rest).
 *
 * - `readPath`: a JSON Pointer or dotted path into the parsed body, own
 *   properties only, at most `MAX_PATH_SEGMENTS` deep.
 * - `mapInboundAlert`: the monitor's mapping applied to the body: Down, Up,
 *   or nothing (the state field is missing or holds neither list's value),
 *   with the root cause and alert id it carries.
 * - `verifyInboundSignature`: HMAC-SHA256 of the raw body under the shared
 *   secret, as hex, optionally prefixed `sha256=`, compared in constant time.
 * - `inboundAlertExcerpt`: the body as stored with a Down: values under keys
 *   that look secret replaced, then cut to 1 KiB.
 * - `InboundRateBudget`: deliveries a token may make, in memory.
 */
import { createHmac, timingSafeEqual } from 'node:crypto'
import type { InboundAlertMapping } from '@/lib/shared/status-inbound-alert'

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

/** HMAC-SHA256 of `body` under `secret`, as hex. */
export function signInboundAlert(body: Uint8Array, secret: string): string {
  return createHmac('sha256', secret).update(body).digest('hex')
}

/** Whether `header` is the body's signature under `secret`. */
export function verifyInboundSignature(
  body: Uint8Array,
  secret: string,
  header: string | null
): boolean {
  if (!header) return false
  const given = header
    .trim()
    .replace(/^sha256=/i, '')
    .toLowerCase()
  if (!/^[0-9a-f]{64}$/.test(given)) return false
  const expected = Buffer.from(signInboundAlert(body, secret), 'hex')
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

  /** Spend one delivery for `key`; false when it is over the budget. */
  take(key: string, now: number): boolean {
    const bucket = this.buckets.get(key)
    const tokens = bucket
      ? Math.min(this.capacity, bucket.tokens + Math.max(0, now - bucket.at) / this.refillMs)
      : this.capacity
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
