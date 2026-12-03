/**
 * Input for a monitor's settings, shared by the admin form, the server
 * functions and the REST API. Every field is optional: on create a missing
 * field takes its default, on edit it keeps the stored value.
 *
 * - `check` is what an HTTP(S), Keyword, Port or DNS monitor checks, stored
 *   as `check_config`. It never holds a secret.
 * - `graceSeconds` is how long a Heartbeat monitor waits past its period
 *   (`intervalSeconds`) for a ping before it is Down. Null takes the
 *   default: 10% of the period, at least a minute.
 * - `downAlertRecipients` and `upAlertRecipients` are the teammates who get
 *   the monitor's Down alerts and Up alerts. Null is the default, every
 *   teammate who manages the status page; an empty list turns that alert off.
 * - `inbound` is an Inbound alert monitor's field mapping
 *   (`status-inbound-alert.ts`), and `signingSecret` its shared secret for
 *   signed alerts: sealed, never returned; left out on edit to keep the
 *   stored one. Signing is on while the mapping names a `signatureHeader`.
 * - `secretHeaders` are request headers sent with each check, sealed apart
 *   from the config and never returned. On edit, leaving it out keeps the
 *   stored ones; a header sent without a value keeps the stored value of the
 *   header with that name; an empty list removes them all.
 *
 * The bounds here keep a request small. The status domain checks the rest
 * against the stored monitor and the plan: the interval floor, the
 * escalation window, the locations and the probe request itself.
 */
import { z } from 'zod'
import { isValidTypeId } from '@quackback/ids'
import { inboundAlertMappingSchema } from './status-inbound-alert'
import {
  dnsProbeInputSchema,
  monitorProbeInputSchema,
  portProbeInputSchema,
} from './status-monitor-probe'

/** The monitor types a person can choose. */
export const MONITOR_CHECK_TYPES = [
  'manual',
  'http',
  'keyword',
  'heartbeat',
  'port',
  'dns',
  'inbound',
] as const
export const MONITOR_VISIBILITIES = ['everyone', 'segments', 'hidden'] as const
export const MONITOR_PUBLISH_MODES = ['confirm_first', 'post_automatically'] as const
/** What a confirmed Down shows as on the status page. */
export const MONITOR_DOWN_STATUSES = [
  'major_outage',
  'partial_outage',
  'degraded_performance',
] as const

/** The longest monitoring interval: one day. */
export const MAX_MONITOR_INTERVAL_SECONDS = 86_400
/** The shortest and longest grace period a Heartbeat monitor waits past its period. */
export const MIN_HEARTBEAT_GRACE_SECONDS = 60
export const MAX_HEARTBEAT_GRACE_SECONDS = 86_400

/** The longest escalation window: two of the longest intervals. */
export const MAX_ESCALATION_MINUTES = 2_880

/**
 * One object for every checked type; the monitor's type says which fields
 * apply, and the status domain checks them against it:
 * - HTTP(S) and Keyword: `url` and the request fields.
 * - Port: `host`, `port` and `tls`.
 * - DNS: `host`, `recordType`, `resolver` and `expectedAnswer`.
 * `timeoutMs` applies to all three, and `certExpiryWarnDays` to HTTPS and
 * Port with TLS.
 */
export const monitorCheckSchema = monitorProbeInputSchema.omit({ headers: true }).extend({
  url: monitorProbeInputSchema.shape.url.optional(),
  host: portProbeInputSchema.shape.host.optional(),
  port: portProbeInputSchema.shape.port.optional(),
  tls: portProbeInputSchema.shape.tls,
  recordType: dnsProbeInputSchema.shape.recordType.optional(),
  resolver: dnsProbeInputSchema.shape.resolver,
  expectedAnswer: dnsProbeInputSchema.shape.expectedAnswer,
  /** Plain request headers, stored and shown. Secrets go in `secretHeaders`. */
  headers: z
    .array(z.object({ name: z.string().min(1).max(128), value: z.string().max(4096) }))
    .max(20)
    .optional(),
  /** Days before the certificate expires to warn the team; null or empty turns it off. */
  certExpiryWarnDays: z.array(z.number().int().min(1).max(365)).max(5).nullable().optional(),
})

export type MonitorCheckInput = z.infer<typeof monitorCheckSchema>

/** The most teammates one alert names. */
export const MAX_ALERT_RECIPIENTS = 100

const alertRecipientsSchema = z
  .array(
    z.string().refine((id) => isValidTypeId(id, 'principal'), { message: 'Choose a teammate.' })
  )
  .max(MAX_ALERT_RECIPIENTS)
  .nullable()
  .optional()

export const monitorSecretHeaderSchema = z.object({
  name: z.string().min(1).max(128),
  /** Left out on edit to keep the stored value of the header with this name. */
  value: z.string().min(1).max(4096).optional(),
})

export const monitorSettingsSchema = z.object({
  checkType: z.enum(MONITOR_CHECK_TYPES).optional(),
  check: monitorCheckSchema.optional(),
  secretHeaders: z.array(monitorSecretHeaderSchema).max(20).optional(),
  inbound: inboundAlertMappingSchema.optional(),
  signingSecret: z.string().min(16).max(256).optional(),
  intervalSeconds: z.number().int().min(1).max(MAX_MONITOR_INTERVAL_SECONDS).optional(),
  graceSeconds: z
    .number()
    .int()
    .min(MIN_HEARTBEAT_GRACE_SECONDS)
    .max(MAX_HEARTBEAT_GRACE_SECONDS)
    .nullable()
    .optional(),
  publicName: z.string().trim().max(200).nullable().optional(),
  visibility: z.enum(MONITOR_VISIBILITIES).optional(),
  publishMode: z.enum(MONITOR_PUBLISH_MODES).optional(),
  escalationMinutes: z.number().int().min(1).max(MAX_ESCALATION_MINUTES).optional(),
  downStatus: z.enum(MONITOR_DOWN_STATUSES).optional(),
  slowThresholdMs: z.number().int().min(1).max(60_000).nullable().optional(),
  slowAsDegraded: z.boolean().optional(),
  /** Chart the monitor's response time on the public status page. */
  showResponseTime: z.boolean().optional(),
  /** Location ids; null checks from every location. */
  checkSources: z.array(z.string().min(1).max(64)).max(20).nullable().optional(),
  /** Down when this many locations fail; null is a majority. */
  downQuorum: z.number().int().min(1).max(20).nullable().optional(),
  downAlertRecipients: alertRecipientsSchema,
  upAlertRecipients: alertRecipientsSchema,
})

export type MonitorSettingsInput = z.infer<typeof monitorSettingsSchema>
