/** The webhook receiver and local form preview must agree on the same JSON. */
import type { InboundAlertMapping } from './status-inbound-alert'

export const MAX_PATH_SEGMENTS = 16
/** The longest root cause taken from an alert. */
export const MAX_INBOUND_MESSAGE_CHARS = 300
/** The longest alert id kept. */
export const MAX_INBOUND_ALERT_ID_CHARS = 200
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
