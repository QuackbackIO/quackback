/**
 * Inbound alert monitors: another tool POSTs a JSON alert to the monitor's
 * webhook URL, and a field mapping on the monitor reads it as Down or Up.
 *
 * - `statePath` names the field that says the state, as a JSON Pointer
 *   (`/data/state`) or a dotted path (`data.state`, `checks.0.state`).
 * - `downValues` and `upValues` are the values of that field meaning Down and
 *   Up. They are matched without regard to case; JSON `true`, `false` and
 *   numbers match their text (`true`, `false`, `1`). A value in neither list
 *   is ignored.
 * - `messagePath`, when set, names the field whose text becomes the root
 *   cause of a Down.
 * - `alertIdPath`, when set, names the field that identifies the alert: a
 *   delivery with the same id and state as the last one is a repeat.
 * - `signatureHeader`, with a shared secret stored sealed apart from the
 *   config, makes every delivery carry an HMAC-SHA256 of its body in that
 *   header.
 * - `timestampHeader`, with signing on, makes every delivery carry its send
 *   time (Unix seconds) in that header, signed with the body (`<time>.<body>`).
 *   One sent more than `INBOUND_TIMESTAMP_TOLERANCE_SECONDS` from now is
 *   refused, so an old alert sent again is accepted only within that
 *   tolerance. Without a timestamp, a signed alert sent again is accepted at
 *   any time.
 * - `staleMinutes`: a Not posted incident posts with no person only while
 *   the last Down alert is at most this old (the sender is still alerting).
 *
 * Presets describe common payload shapes; they fill the mapping and can be
 * edited after.
 */
import { z } from 'zod'

export const DEFAULT_INBOUND_STALE_MINUTES = 30
export const MIN_INBOUND_STALE_MINUTES = 5
export const MAX_INBOUND_STALE_MINUTES = 1_440
/** The largest alert body accepted, in bytes. */
export const MAX_INBOUND_ALERT_BYTES = 64 * 1024
/** The header a signed alert carries when none is named. */
export const DEFAULT_INBOUND_SIGNATURE_HEADER = 'X-Signature'
/** The header a signed timestamp is sent in when none is named. */
export const DEFAULT_INBOUND_TIMESTAMP_HEADER = 'X-Timestamp'
/** How far a signed timestamp may be from now, either way. */
export const INBOUND_TIMESTAMP_TOLERANCE_SECONDS = 300

const PATH_MAX = 200
/** An HTTP header name (RFC 9110 token). */
const HEADER_NAME = /^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/

const pathSchema = z.string().trim().min(1).max(PATH_MAX)
const valuesSchema = z.array(z.string().trim().min(1).max(100)).min(1).max(10)

export const inboundAlertMappingSchema = z.object({
  statePath: pathSchema,
  downValues: valuesSchema,
  upValues: valuesSchema,
  messagePath: pathSchema.nullable().optional(),
  alertIdPath: pathSchema.nullable().optional(),
  signatureHeader: z
    .string()
    .trim()
    .min(1)
    .max(100)
    .regex(HEADER_NAME, { message: 'Enter a header name, such as X-Signature.' })
    .nullable()
    .optional(),
  timestampHeader: z
    .string()
    .trim()
    .min(1)
    .max(100)
    .regex(HEADER_NAME, { message: 'Enter a header name, such as X-Timestamp.' })
    .nullable()
    .optional(),
  staleMinutes: z
    .number()
    .int()
    .min(MIN_INBOUND_STALE_MINUTES)
    .max(MAX_INBOUND_STALE_MINUTES)
    .optional(),
})

export type InboundAlertMapping = z.infer<typeof inboundAlertMappingSchema>

export const INBOUND_ALERT_PRESET_IDS = ['status_up_down', 'state_alerting_ok', 'is_up'] as const
export type InboundAlertPresetId = (typeof INBOUND_ALERT_PRESET_IDS)[number]

/** Common payload shapes, named by the shape. */
export const INBOUND_ALERT_PRESETS: Record<
  InboundAlertPresetId,
  Pick<InboundAlertMapping, 'statePath' | 'downValues' | 'upValues' | 'messagePath'>
> = {
  /** `{ "status": "down" | "up", "message": "..." }` */
  status_up_down: {
    statePath: 'status',
    downValues: ['down'],
    upValues: ['up'],
    messagePath: 'message',
  },
  /** `{ "state": "alerting" | "ok", "message": "..." }` */
  state_alerting_ok: {
    statePath: 'state',
    downValues: ['alerting'],
    upValues: ['ok'],
    messagePath: 'message',
  },
  /** `{ "is_up": false | true }` */
  is_up: { statePath: 'is_up', downValues: ['false'], upValues: ['true'], messagePath: null },
}

/** The preset a mapping matches exactly, or null when it was edited. */
export function matchingInboundPreset(
  mapping: Pick<InboundAlertMapping, 'statePath' | 'downValues' | 'upValues'>
): InboundAlertPresetId | null {
  const same = (a: readonly string[], b: readonly string[]) =>
    a.length === b.length && a.every((v, i) => v.toLowerCase() === b[i]?.toLowerCase())
  for (const id of INBOUND_ALERT_PRESET_IDS) {
    const preset = INBOUND_ALERT_PRESETS[id]
    if (
      preset.statePath === mapping.statePath &&
      same(preset.downValues, mapping.downValues) &&
      same(preset.upValues, mapping.upValues)
    ) {
      return id
    }
  }
  return null
}
