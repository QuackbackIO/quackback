/**
 * Status Page API Schema Registrations
 */
import 'zod-openapi'
import { z } from 'zod'
import {
  registerPath,
  TypeIdSchema,
  createItemResponseSchema,
  createPaginatedResponseSchema,
  asSchema,
} from '../openapi'
import {
  TimestampSchema,
  NullableTimestampSchema,
  UnauthorizedErrorSchema,
  NotFoundErrorSchema,
  ValidationErrorSchema,
} from './common'
import { ForbiddenErrorSchema, errorResponses } from './errors'
import {
  MONITOR_CHECK_TYPES,
  MONITOR_PUBLISH_MODES,
  MONITOR_VISIBILITIES,
  monitorCheckSchema,
  monitorSettingsSchema,
} from '@/lib/shared/status-monitor-config'
import {
  MAX_INBOUND_ALERT_BYTES,
  inboundAlertMappingSchema,
} from '@/lib/shared/status-inbound-alert'
import { MAX_MONITOR_IMPORT_ROWS, monitorImportSchema } from '@/lib/shared/status-monitor-import'

const ComponentStatusSchema = z
  .enum([
    'operational',
    'degraded_performance',
    'partial_outage',
    'major_outage',
    'under_maintenance',
  ])
  .meta({ description: 'Component status', example: 'operational' })

const IncidentLifecycleStatusSchema = z
  .enum([
    'investigating',
    'identified',
    'monitoring',
    'resolved',
    'scheduled',
    'in_progress',
    'verifying',
    'completed',
  ])
  .meta({
    description:
      'Incident lifecycle (investigating|identified|monitoring|resolved) or maintenance lifecycle (scheduled|in_progress|verifying|completed), depending on `kind`.',
  })

const IncidentImpactSchema = z
  .enum(['none', 'minor', 'major', 'critical', 'maintenance'])
  .meta({ description: 'Incident impact severity' })

// Component schemas

const MonitorCheckResponseSchema = monitorCheckSchema
  .extend({
    secretHeaderNames: z.array(z.string()).meta({
      description: 'Names of the secret request headers. Their values are never returned.',
    }),
  })
  .meta({
    description:
      'What a checked monitor checks. Returned only to keys whose creator holds status_page.manage.',
  })

const InboundAlertMappingResponseSchema = inboundAlertMappingSchema
  .extend({
    hasSigningSecret: z.boolean().meta({
      description: 'Whether a signing secret is stored. The secret is never returned.',
    }),
  })
  .meta({
    description:
      "An inbound alert monitor's field mapping. Returned only to keys whose creator holds status_page.manage.",
  })

const StatusComponentSchema = z.object({
  id: TypeIdSchema.meta({ example: 'status_component_01h455vb4pex5vsknk084sn02q' }),
  groupId: TypeIdSchema.nullable(),
  name: z.string().meta({ example: 'API', description: 'Friendly name, for the team' }),
  description: z.string().nullable(),
  status: ComponentStatusSchema,
  position: z.number(),
  showUptime: z.boolean(),
  segmentIds: z.array(z.string()),
  checkType: z.enum(MONITOR_CHECK_TYPES).meta({
    description:
      'manual: a person sets the status. http and keyword: an HTTP(S) request, checked on a schedule. port: a TCP connection to host:port, optionally with TLS, checked on a schedule. dns: a name resolved for a record type, optionally matching an expected answer, checked on a schedule. heartbeat: Down when no ping arrives within the period (intervalSeconds) plus the grace period. inbound: Down and Up come from alerts another tool POSTs to its webhook URL, read through its field mapping (inboundAlert).',
  }),
  visibility: z.enum(MONITOR_VISIBILITIES).meta({
    description:
      'everyone, segments (only the segments in segmentIds), or hidden (alerts only, never on the status page)',
  }),
  publicName: z
    .string()
    .nullable()
    .meta({ description: 'Name on the status page; null shows the friendly name' }),
  paused: z.boolean().meta({ description: 'A paused checked monitor is not checked' }),
  intervalSeconds: z.number().nullable().meta({ description: 'Monitoring interval' }),
  publishMode: z.enum(MONITOR_PUBLISH_MODES),
  downStatus: ComponentStatusSchema.meta({ description: 'What a confirmed Down shows as' }),
  escalationMinutes: z.number(),
  slowThresholdMs: z.number().nullable(),
  slowAsDegraded: z.boolean(),
  showResponseTime: z.boolean().meta({
    description:
      "Whether the public status page charts the monitor's response time. Off by default.",
  }),
  checkSources: z.array(z.string()).nullable().meta({
    description: 'Locations the monitor is checked from; null is every location',
  }),
  downQuorum: z.number().nullable().meta({
    description: 'Down when this many locations fail; null is a majority',
  }),
  graceSeconds: z.number().nullable().meta({
    description:
      "A heartbeat monitor's grace period in seconds, the default filled in; null for other types",
  }),
  checkConfig: MonitorCheckResponseSchema.nullable().optional(),
  inboundAlert: InboundAlertMappingResponseSchema.nullable().optional(),
  downAlertRecipients: z.array(z.string()).nullable().optional().meta({
    description:
      "Principal ids of the teammates who get the monitor's Down alerts; null is every teammate who manages the status page, [] turns them off. Returned to keys whose creator holds status_page.manage.",
  }),
  upAlertRecipients: z.array(z.string()).nullable().optional().meta({
    description:
      "Principal ids of the teammates who get the monitor's Up alerts; null is every teammate who manages the status page, [] turns them off. Returned to keys whose creator holds status_page.manage.",
  }),
  pingUrl: z.string().optional().meta({
    description:
      "A heartbeat monitor's ping URL. Returned only by the request that issued it (a create, a switch to heartbeat, or a rotate), to keys whose creator holds status_page.manage. It is never shown again.",
  }),
  webhookUrl: z.string().optional().meta({
    description:
      "An inbound alert monitor's webhook URL. Returned only by the request that issued it (a create, a switch to inbound, or a rotate), to keys whose creator holds status_page.manage. It is never shown again.",
  }),
})

const monitorSettingsFields = {
  ...monitorSettingsSchema.shape,
  checkType: monitorSettingsSchema.shape.checkType.meta({
    description:
      'Manual (a person sets the status), HTTP(S), Keyword, Port, DNS, Heartbeat or Inbound alert (inbound). Checked types need a plan that includes checked monitors. A new heartbeat monitor returns its ping URL once, as pingUrl; a new inbound alert monitor its webhook URL, as webhookUrl.',
  }),
  check: monitorSettingsSchema.shape.check.meta({
    description:
      'What a checked monitor checks. HTTP(S) and Keyword: url and the request fields. Port: host, port (1 to 65535, not on the fetch standard\'s bad-port list) and tls. DNS: host (the name), recordType (A, AAAA, CNAME, MX, TXT or NS), resolver (an IP address; absent uses the system resolver) and expectedAnswer ({ mode: contains or equals, value }; MX answers read "priority host"). timeoutMs applies to all of them; certExpiryWarnDays to HTTPS and to Port with tls. Fields of other types are dropped. Replaces the stored check as a whole. Changing what is checked resets the monitor to Pending.',
  }),
  secretHeaders: monitorSettingsSchema.shape.secretHeaders.meta({
    description:
      'Request headers sent with each HTTP(S) or Keyword check and never returned; a Port or DNS monitor takes none. Left out on update, the stored ones are kept; a header without a value keeps its stored value (not when the URL moves to another site); an empty list removes them.',
  }),
  inbound: monitorSettingsSchema.shape.inbound.meta({
    description:
      'Inbound alert only: how an alert reads as Down or Up. statePath is the field that says the state, as a JSON Pointer (/data/state) or a dotted path (data.state, checks.0.state). downValues and upValues are its values meaning Down and Up, matched without regard to case; JSON true, false and numbers match their text. A delivery whose state is in neither list is ignored. messagePath names the field used as the root cause of a Down; alertIdPath the field that identifies an alert, so a repeat of the same alert and state only refreshes when it was last seen. signatureHeader turns on signed alerts (with signingSecret). timestampHeader, with signing on, requires each alert to carry its send time in Unix seconds in that header, signed as <time>.<body>; one more than 5 minutes from now is refused, so an old alert sent again is accepted only within those 5 minutes; without it, a signed alert sent again is accepted at any time. staleMinutes (5 to 1440, default 30): an unattended post goes out only while the last Down alert is no older than this. Replaces the stored mapping as a whole.',
  }),
  signingSecret: monitorSettingsSchema.shape.signingSecret.meta({
    description:
      'Inbound alert only: the shared secret signed alerts are checked with (HMAC-SHA256 of the raw body, or of <timestamp>.<body> with timestampHeader, as hex, optionally prefixed sha256=, in the signatureHeader header). Never returned. Left out on update, the stored one is kept; required when signatureHeader is set and none is stored.',
  }),
  intervalSeconds: monitorSettingsSchema.shape.intervalSeconds.meta({
    description:
      'Monitoring interval; for a heartbeat, the period a ping is due in. Refused below the plan floor. An inbound alert monitor has none.',
  }),
  graceSeconds: monitorSettingsSchema.shape.graceSeconds.meta({
    description:
      'Heartbeat only: how long past the period to wait for a ping before Down. Null is 10% of the period, at least 60 seconds.',
  }),
  escalationMinutes: monitorSettingsSchema.shape.escalationMinutes.meta({
    description:
      'Under confirm_first, how long to wait for a person before posting. At least 2 monitoring intervals (not for heartbeat or inbound alert monitors).',
  }),
  checkSources: monitorSettingsSchema.shape.checkSources.meta({
    description:
      'Locations to check from; null is every location. Fixed while only one location is available.',
  }),
  downQuorum: monitorSettingsSchema.shape.downQuorum.meta({
    description:
      'Down when this many locations fail; null is a majority. Fixed while only one location is available.',
  }),
  downAlertRecipients: monitorSettingsSchema.shape.downAlertRecipients.meta({
    description:
      "Principal ids of the teammates who get the monitor's Down alerts. Null (the default) is every teammate who manages the status page; [] turns them off.",
  }),
  upAlertRecipients: monitorSettingsSchema.shape.upAlertRecipients.meta({
    description:
      "Principal ids of the teammates who get the monitor's Up alerts. Null (the default) is every teammate who manages the status page; [] turns them off.",
  }),
}

const PublicStatusComponentSchema = z.object({
  id: TypeIdSchema,
  name: z.string(),
  description: z.string().nullable(),
  status: ComponentStatusSchema,
  showUptime: z.boolean(),
})

const CreateStatusComponentSchema = z
  .object({
    name: z.string().min(1).max(200).meta({ example: 'API' }),
    description: z.string().max(2000).nullable().optional(),
    groupId: z.string().nullable().optional().meta({ description: 'Status component group ID' }),
    status: ComponentStatusSchema.optional(),
    showUptime: z.boolean().optional(),
    segmentIds: z.array(z.string()).optional(),
    ...monitorSettingsFields,
  })
  .meta({ description: 'Create status monitor request body' })

const UpdateStatusComponentSchema = z
  .object({
    name: z.string().min(1).max(200).optional(),
    description: z.string().max(2000).nullable().optional(),
    groupId: z.string().nullable().optional(),
    showUptime: z.boolean().optional(),
    segmentIds: z.array(z.string()).optional(),
    status: ComponentStatusSchema.optional().meta({
      description:
        "Sets the status of a manual monitor, which the page shows unless an open incident or running maintenance is worse. It stays when they end. A checked monitor takes its status from its check and refuses this with 409 MONITOR_CONTROLLED. To set a monitor's state from another monitoring tool, use an inbound alert monitor and POST that tool's alerts to its webhook URL (/status/inbound/{token}).",
    }),
    paused: z.boolean().optional().meta({
      description:
        'Pause or resume a checked monitor. Paused, it is not checked and its line shows the status last set by hand.',
    }),
    ...monitorSettingsFields,
  })
  .meta({ description: 'Update status monitor request body (all fields optional)' })

// Incident schemas

const IncidentAffectedComponentSchema = z.object({
  componentId: z.string(),
  componentStatus: ComponentStatusSchema,
})

const IncidentUpdateSchema = z.object({
  id: TypeIdSchema,
  status: IncidentLifecycleStatusSchema,
  body: z.string(),
  createdAt: TimestampSchema,
})

const AdminIncidentUpdateSchema = IncidentUpdateSchema.extend({
  createdBy: TypeIdSchema.nullable().meta({
    description: 'Principal ID of whoever posted the update; null for an automatic one',
  }),
  notifiedAt: NullableTimestampSchema.meta({
    description: 'When subscribers were emailed this update; null when it was not emailed',
  }),
})

const StatusIncidentSchema = z.object({
  id: TypeIdSchema.meta({ example: 'status_incident_01h455vb4pex5vsknk084sn02q' }),
  kind: z.enum(['incident', 'maintenance']),
  title: z.string(),
  status: IncidentLifecycleStatusSchema,
  impact: IncidentImpactSchema,
  impactOverride: z.boolean(),
  scheduledStartAt: NullableTimestampSchema,
  scheduledEndAt: NullableTimestampSchema,
  autoStart: z.boolean(),
  autoComplete: z.boolean(),
  startedAt: TimestampSchema,
  resolvedAt: NullableTimestampSchema,
  backfilled: z.boolean(),
  notifiedAt: NullableTimestampSchema,
  createdBy: TypeIdSchema.nullable(),
  createdAt: TimestampSchema,
  updatedAt: TimestampSchema,
  affectedComponents: z.array(
    z.object({
      componentId: TypeIdSchema,
      componentStatus: ComponentStatusSchema,
      name: z.string(),
      segmentIds: z.array(z.string()),
    })
  ),
  updates: z.array(AdminIncidentUpdateSchema),
})

const CreateStatusIncidentSchema = z
  .object({
    templateId: TypeIdSchema.optional().meta({
      description:
        'Record which incident template you used. Supply the actual title and body separately.',
    }),
    kind: z.enum(['incident', 'maintenance']),
    title: z.string().min(1).max(200),
    status: IncidentLifecycleStatusSchema,
    impact: IncidentImpactSchema.optional(),
    impactOverride: z.boolean().optional(),
    affectedComponents: z.array(IncidentAffectedComponentSchema).min(1),
    body: z.string().min(1).meta({ description: 'Body of the first status update' }),
    scheduledStartAt: z.string().datetime().nullable().optional().meta({
      description:
        'Planned start of a maintenance window. Required, with scheduledEndAt, for a window created "scheduled", or "completed" without a backfill',
    }),
    scheduledEndAt: z.string().datetime().nullable().optional().meta({
      description:
        'Planned end of a maintenance window, after scheduledStartAt. Required with scheduledStartAt for a "scheduled" or (non-backfill) "completed" window; a window created "in_progress" or "verifying" may leave it open',
    }),
    autoStart: z.boolean().optional(),
    autoComplete: z.boolean().optional(),
    backfill: z
      .object({ startedAt: z.string().datetime(), resolvedAt: z.string().datetime() })
      .optional()
      .meta({ description: 'Creates the incident already resolved, historical; never notifies' }),
    notifySubscribers: z.boolean().optional().meta({ default: true }),
  })
  .meta({ description: 'Create status incident/maintenance request body' })

const PostIncidentUpdateSchema = z
  .object({
    templateId: TypeIdSchema.optional().meta({
      description:
        'Record which incident template you used. Supply the actual title and body separately.',
    }),
    status: IncidentLifecycleStatusSchema,
    body: z.string().min(1),
    skipRestore: z.boolean().optional().meta({
      description:
        'When the new status is terminal, keep affected components at the status they show instead of releasing them',
    }),
    notifySubscribers: z.boolean().optional().meta({
      description:
        'Email this update to the subscribers of the affected services. When omitted, it is on for an update that resolves an incident whose publish emailed subscribers, and off for every other update. A backfilled incident never emails.',
    }),
  })
  .meta({ description: 'Post an incident/maintenance lifecycle update' })

// Summary (public snapshot)

const StatusSummarySchema = z
  .object({
    status: ComponentStatusSchema.meta({ description: 'Worst-of status across all components' }),
    components: z.array(PublicStatusComponentSchema),
    activeIncidents: z.array(
      z.object({
        id: TypeIdSchema,
        kind: z.enum(['incident', 'maintenance']),
        title: z.string(),
        status: IncidentLifecycleStatusSchema,
        impact: IncidentImpactSchema,
        scheduledStartAt: NullableTimestampSchema,
        scheduledEndAt: NullableTimestampSchema,
        startedAt: TimestampSchema,
        resolvedAt: NullableTimestampSchema,
        affectedComponents: z.array(
          z.object({ id: TypeIdSchema, name: z.string(), componentStatus: ComponentStatusSchema })
        ),
        updates: z.array(IncidentUpdateSchema),
      })
    ),
  })
  .meta({ description: 'Public status page snapshot' })

// Register GET /status/summary
registerPath('/status/summary', {
  get: {
    tags: ['Status'],
    summary: 'Get the status page summary',
    description:
      'Top-level status, all components, and active incidents — the public page snapshot. Requires the read:feedback scope.',
    responses: {
      200: {
        description: 'Status page summary',
        content: {
          'application/json': {
            schema: createItemResponseSchema(StatusSummarySchema, 'Status summary'),
          },
        },
      },
      401: {
        description: 'Unauthorized',
        content: { 'application/json': { schema: UnauthorizedErrorSchema } },
      },
      403: {
        description: 'The key lacks the read:feedback scope',
        content: { 'application/json': { schema: ForbiddenErrorSchema } },
      },
    },
  },
})

const UptimeRangesSchema = z
  .object({
    h24: z.number().nullable(),
    d7: z.number().nullable(),
    d30: z.number().nullable(),
    d90: z.number().nullable(),
  })
  .meta({
    description:
      'Uptime in percent over the last 24 hours and 7, 30 and 90 days; null where nothing was measured',
  })

const PublicIncidentSchema = StatusSummarySchema.shape.activeIncidents.element

const PublicStatusSummarySchema = z
  .object({
    page: z.object({
      name: z.string().meta({ example: 'Acme' }),
      url: z.string().meta({ example: 'https://status.example.com/' }),
    }),
    status: ComponentStatusSchema.meta({ description: 'Worst-of status across the services' }),
    uptime: UptimeRangesSchema.meta({
      description:
        "The mean of the services' uptime over each range, leaving out services with under 24 hours of measured history unless every service is that new",
    }),
    components: z.array(
      z.object({
        id: TypeIdSchema,
        name: z.string().meta({ description: 'Name on status page', example: 'API' }),
        group: z.string().nullable().meta({ description: "The group's name, if any" }),
        status: ComponentStatusSchema,
        uptime: UptimeRangesSchema.nullable().meta({
          description: "Null when the service's uptime bar is turned off",
        }),
      })
    ),
    activeIncidents: z.array(PublicIncidentSchema).meta({
      description: 'Open incidents and maintenance in progress',
    }),
    scheduledMaintenance: z.array(PublicIncidentSchema),
  })
  .meta({ description: 'The public status page as data' })

// Register GET /status/summary.json
registerPath('/status/summary.json', {
  get: {
    tags: ['Status'],
    summary: 'Get the public status page as data',
    description:
      'What the status page shows an anonymous visitor, as JSON, whoever asks: overall status and uptime, each service by its name on the status page, open incidents and maintenance, and scheduled maintenance. Public: no API key needed. Hidden monitors and services narrowed to segments never appear, and incidents appear once posted. Every response may be cached by a CDN, and served stale for up to a day while the origin is down.',
    security: [],
    responses: {
      200: {
        description: 'Status page summary',
        content: {
          'application/json': {
            schema: createItemResponseSchema(PublicStatusSummarySchema, 'Public status summary'),
          },
        },
      },
      404: {
        description: 'The status page is not published, or is not public',
        content: { 'application/json': { schema: NotFoundErrorSchema } },
      },
    },
  },
})

// Register GET /status/badge.svg
registerPath('/status/badge.svg', {
  get: {
    tags: ['Status'],
    summary: 'Get a status badge',
    description:
      "An SVG badge saying whether the status page, or one monitor, is Up, has Issues, is Down, or is Unknown, with its uptime when asked. Public: no API key needed. It always shows what an anonymous visitor's page shows, so a monitor that is hidden, narrowed to segments or missing reads Unknown, as does a page that is not public. Responses may be cached by a CDN.",
    security: [],
    parameters: [
      {
        name: 'monitor',
        in: 'query' as const,
        required: false,
        schema: { type: 'string' as const },
        description: "A monitor's id, for its badge; left out, the whole page's",
      },
      {
        name: 'uptime',
        in: 'query' as const,
        required: false,
        schema: { type: 'string' as const, enum: ['24h', '7d', '30d', '90d'] },
        description: 'Add the uptime over this range',
      },
    ],
    responses: {
      200: {
        description: 'The badge',
        content: { 'image/svg+xml': { schema: { type: 'string' as const } } },
      },
    },
  },
})

const MonitorIpsSchema = z
  .object({
    ips: z.array(z.string()).meta({
      description: 'IPv4 and IPv6 addresses or CIDR ranges. Empty when none are published.',
      example: ['203.0.113.7', '2001:db8::7'],
    }),
  })
  .meta({ description: 'Addresses uptime checks leave from' })

// Register GET /status/monitor-ips
registerPath('/status/monitor-ips', {
  get: {
    tags: ['Status'],
    summary: 'List the addresses uptime checks come from',
    description:
      'The addresses uptime checks leave from, so a target can allow them through its firewall. Public: no API key needed. Responses may be cached for an hour.',
    security: [],
    responses: {
      200: {
        description: 'Published addresses',
        content: {
          'application/json': {
            schema: createItemResponseSchema(MonitorIpsSchema, 'Monitor addresses'),
          },
        },
      },
    },
  },
})

// Register GET+POST+HEAD /status/heartbeat/{token}
const heartbeatPing = (method: string) => ({
  tags: ['Status'],
  summary: `Ping a heartbeat monitor (${method})`,
  description:
    'Records a ping for the heartbeat monitor the token belongs to. The token in the path is the only credential: no API key. Pings are stored at most once every 10 seconds per token; the rest are answered and not stored. The response has no body.',
  security: [],
  parameters: [
    {
      name: 'token',
      in: 'path' as const,
      required: true,
      schema: { type: 'string' as const, pattern: '^[0-9a-f]{64}$' },
      description: "The token from the monitor's ping URL",
    },
  ],
  responses: {
    200: { description: 'Ping received' },
    404: { description: 'No heartbeat monitor has this token' },
    429: { description: 'Too many pings from this address; see the Retry-After header' },
    503: { description: 'The ping could not be stored; try again' },
  },
})
registerPath('/status/heartbeat/{token}', {
  get: heartbeatPing('GET'),
  post: heartbeatPing('POST'),
  head: heartbeatPing('HEAD'),
})

// Register POST /status/inbound/{token}
registerPath('/status/inbound/{token}', {
  post: {
    tags: ['Status'],
    summary: 'Send an alert to an inbound alert monitor',
    description: `Records an alert for the inbound alert monitor the token belongs to: the monitor's field mapping reads the JSON body as Down or Up. The token in the path is the only credential: no API key. When the monitor has signing on, the body must carry its HMAC-SHA256 signature in the named header. Bodies are capped at ${MAX_INBOUND_ALERT_BYTES / 1024} KiB. Deliveries are rate limited per token; over the limit the answer is 429 with Retry-After, and the alert should be sent again. Only the mapped message and a redacted excerpt of at most 1 KiB are stored, with a Down.`,
    security: [],
    parameters: [
      {
        name: 'token',
        in: 'path' as const,
        required: true,
        schema: { type: 'string' as const, pattern: '^[0-9a-f]{64}$' },
        description: "The token from the monitor's webhook URL",
      },
    ],
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: {
            type: 'object' as const,
            description: "Any JSON object; the monitor's field mapping says where its state is",
          },
        },
      },
    },
    responses: {
      200: {
        description:
          'Alert recorded. state is down or up; duplicate is true when it repeated the last alert (same alert id and state) and only refreshed when it was last seen.',
        content: {
          'application/json': {
            schema: asSchema(
              z.object({
                accepted: z.literal(true),
                state: z.enum(['down', 'up']),
                duplicate: z.boolean(),
              })
            ),
          },
        },
      },
      202: { description: "Received, but its state is in neither of the monitor's lists; ignored" },
      400: { description: 'The body is not JSON' },
      401: { description: 'The monitor wants a signature, and it is missing or wrong' },
      404: { description: 'No inbound alert monitor has this token' },
      413: { description: 'The body is larger than the cap' },
      429: {
        description:
          'Too many alerts for this token, too many unknown tokens from this address, or a URL issued moments ago; send it again after Retry-After seconds',
      },
      503: { description: 'The alert could not be recorded; send it again' },
    },
  },
})

// Component/service shared response + param building blocks. `/status/services*`
// is the current public naming (D4: the workspace's public wording is
// "service"); `/status/components*` is the deprecated original path. Both
// register the exact same schemas — only summaries/descriptions/param names
// differ — so the shapes live once here instead of twice below.

const componentUnauthorizedResponse = {
  description: 'Unauthorized',
  content: { 'application/json': { schema: UnauthorizedErrorSchema } },
} as const

const componentReadForbiddenResponse = {
  description:
    'The key lacks the read:feedback scope, or its creator lacks both the status_page.publish and status_page.manage permissions',
  content: { 'application/json': { schema: ForbiddenErrorSchema } },
} as const

const componentReadRequirement =
  ' Requires the read:feedback scope and the status_page.publish or status_page.manage permission.'

const componentValidationErrorResponse = {
  description: 'Validation error',
  content: { 'application/json': { schema: ValidationErrorSchema } },
} as const

const MonitorControlledErrorSchema = z
  .object({
    error: z.object({
      code: z.enum(['MONITOR_CONTROLLED', 'STATUS_MONITOR_CHANGED']),
      message: z.string(),
    }),
  })
  .meta({
    description:
      "MONITOR_CONTROLLED: a checked monitor's status comes from its check; to drive one from another tool, use an inbound alert monitor's webhook URL. STATUS_MONITOR_CHANGED: the monitor changed while the request was applied; try again.",
  })

const TierLimitErrorSchema = z
  .object({
    error: z.literal('tier_limit_exceeded'),
    limit: z.enum(['maxStatusComponents', 'maxStatusMonitors']),
    message: z.string(),
    current: z.number().optional(),
    max: z.number().optional(),
  })
  .meta({ description: 'Plan limit error' })

const componentLimitResponse = {
  description:
    'The plan has no room: maxStatusComponents for a visible monitor, maxStatusMonitors for a checked one',
  content: { 'application/json': { schema: TierLimitErrorSchema } },
} as const

function componentNotFoundResponse(label: string) {
  return {
    description: `Status ${label} not found`,
    content: { 'application/json': { schema: NotFoundErrorSchema } },
  }
}

function componentIdParam(paramName: string, label: string) {
  return [
    {
      name: paramName,
      in: 'path' as const,
      required: true,
      schema: { type: 'string' as const },
      description: `Status ${label} ID`,
    },
  ]
}

/** `label` is 'component' or 'service'; `deprecatedNote` is set only for the legacy path. */
function componentCollectionPath(label: string, deprecatedNote?: string) {
  const deprecated = deprecatedNote ? ({ deprecated: true } as const) : {}
  return {
    get: {
      tags: ['Status'],
      summary: `List status ${label}s`,
      description: `Returns all status ${label}s (grouped and ungrouped), flattened. Hidden monitors are left out unless \`include=hidden\`. \`checkConfig\` is returned only to keys whose creator holds status_page.manage.${componentReadRequirement}${deprecatedNote ?? ''}`,
      ...deprecated,
      parameters: [
        {
          name: 'include',
          in: 'query' as const,
          required: false,
          schema: { type: 'string' as const, enum: ['hidden'] },
          description: 'Set to `hidden` to include hidden monitors',
        },
      ],
      responses: {
        200: {
          description: `List of status ${label}s`,
          content: {
            'application/json': {
              schema: createPaginatedResponseSchema(
                StatusComponentSchema,
                `List of status ${label}s`
              ),
            },
          },
        },
        401: componentUnauthorizedResponse,
        403: componentReadForbiddenResponse,
      },
    },
    post: {
      tags: ['Status'],
      summary: `Create a status ${label}`,
      description: `Create a new status ${label}. A visible one is subject to the plan’s maxStatusComponents limit, a checked one to maxStatusMonitors.${deprecatedNote ?? ''}`,
      ...deprecated,
      requestBody: {
        required: true,
        content: { 'application/json': { schema: asSchema(CreateStatusComponentSchema) } },
      },
      responses: {
        201: {
          description: `Status ${label} created`,
          content: {
            'application/json': {
              schema: createItemResponseSchema(StatusComponentSchema, `Created status ${label}`),
            },
          },
        },
        400: componentValidationErrorResponse,
        401: componentUnauthorizedResponse,
        402: componentLimitResponse,
        ...errorResponses(409),
      },
    },
  }
}

function componentDetailPath(label: string, paramName: string, deprecatedNote?: string) {
  const deprecated = deprecatedNote ? ({ deprecated: true } as const) : {}
  return {
    get: {
      tags: ['Status'],
      summary: `Get a status ${label}`,
      description: `${componentReadRequirement.trim()}${deprecatedNote ?? ''}`,
      ...deprecated,
      parameters: componentIdParam(paramName, label),
      responses: {
        200: {
          description: `Status ${label} details`,
          content: {
            'application/json': {
              schema: createItemResponseSchema(StatusComponentSchema, `Status ${label} details`),
            },
          },
        },
        401: componentUnauthorizedResponse,
        403: componentReadForbiddenResponse,
        404: componentNotFoundResponse(label),
      },
    },
    patch: {
      tags: ['Status'],
      summary: `Update a status ${label}`,
      description: `Updates details and settings, pauses or resumes the check, and/or sets the status of a manual monitor. A checked monitor refuses \`status\` with 409 \`MONITOR_CONTROLLED\`, and nothing in the request is applied. Changing what a monitor checks resets it to Pending.${deprecatedNote ?? ''}`,
      ...deprecated,
      parameters: componentIdParam(paramName, label),
      requestBody: {
        required: true,
        content: { 'application/json': { schema: asSchema(UpdateStatusComponentSchema) } },
      },
      responses: {
        200: {
          description: `Status ${label} updated`,
          content: {
            'application/json': {
              schema: createItemResponseSchema(StatusComponentSchema, `Updated status ${label}`),
            },
          },
        },
        400: componentValidationErrorResponse,
        401: componentUnauthorizedResponse,
        402: componentLimitResponse,
        404: componentNotFoundResponse(label),
        409: {
          description: `The ${label} is a checked monitor, whose status comes from its check, or it changed while the request was applied`,
          content: { 'application/json': { schema: MonitorControlledErrorSchema } },
        },
      },
    },
  }
}

// Register GET+POST /status/monitors (the main resource)
registerPath('/status/monitors', componentCollectionPath('monitor'))

// Register GET+PATCH+DELETE /status/monitors/{monitorId}
registerPath('/status/monitors/{monitorId}', {
  ...componentDetailPath('monitor', 'monitorId'),
  delete: {
    tags: ['Status'],
    summary: 'Delete a status monitor',
    description:
      'Deletes a monitor. Its incident history stays readable, and a checked monitor is no longer checked. Requires status_page.manage.',
    parameters: componentIdParam('monitorId', 'monitor'),
    responses: {
      204: { description: 'Status monitor deleted' },
      401: componentUnauthorizedResponse,
      404: componentNotFoundResponse('monitor'),
    },
  },
})

// Register POST /status/monitors/{monitorId}/ping-url
registerPath('/status/monitors/{monitorId}/ping-url', {
  post: {
    tags: ['Status'],
    summary: "Rotate a heartbeat monitor's ping URL",
    description:
      'Issues a new ping URL for a heartbeat monitor and returns it this once. The old URL stops working at once. Requires status_page.manage.',
    parameters: componentIdParam('monitorId', 'monitor'),
    responses: {
      200: {
        description: 'The new ping URL',
        content: {
          'application/json': {
            schema: createItemResponseSchema(
              z.object({ pingUrl: z.string() }),
              'Heartbeat ping URL'
            ),
          },
        },
      },
      401: componentUnauthorizedResponse,
      404: componentNotFoundResponse('monitor'),
    },
  },
})

// Register POST /status/monitors/{monitorId}/webhook-url
registerPath('/status/monitors/{monitorId}/webhook-url', {
  post: {
    tags: ['Status'],
    summary: "Rotate an inbound alert monitor's webhook URL",
    description:
      'Issues a new webhook URL for an inbound alert monitor and returns it this once. The old URL stops working at once. Requires status_page.manage.',
    parameters: componentIdParam('monitorId', 'monitor'),
    responses: {
      200: {
        description: 'The new webhook URL',
        content: {
          'application/json': {
            schema: createItemResponseSchema(
              z.object({ webhookUrl: z.string() }),
              'Inbound alert webhook URL'
            ),
          },
        },
      },
      401: componentUnauthorizedResponse,
      404: componentNotFoundResponse('monitor'),
    },
  },
})

const MonitorImportRowSchema = z.object({
  row: z.number().meta({
    description:
      "The row's number: its line in a CSV (2 is the first after the header), its position in JSON (from 1)",
  }),
  name: z.string(),
  type: z.string(),
  target: z.string().nullable().meta({ description: 'The url column' }),
  intervalSeconds: z.number().nullable(),
  group: z.string().nullable(),
  newGroup: z.boolean().meta({ description: 'Whether the import creates this group' }),
  visibility: z.enum(['everyone', 'hidden']),
  errors: z
    .array(z.string())
    .meta({ description: 'What is wrong with the row; empty when it can be created' }),
})

// Register POST /status/monitors/import
registerPath('/status/monitors/import', {
  post: {
    tags: ['Status'],
    summary: 'Import status monitors',
    description: `Checks a CSV or JSON file of monitors and, unless dryRun, creates them. Columns (CSV headers or JSON keys): name (required), type (manual, http, keyword, port or dns; empty is http with a url, manual without), url (the URL, host:port for port, the name for dns), interval (seconds), keyword, group (created when missing), public_name, visibility (everyone or hidden). JSON is a list of objects or { "monitors": [...] }. At most ${MAX_MONITOR_IMPORT_ROWS} rows. Each row is checked as a new monitor would be, a name already in use is refused, and the file is checked against the plan's monitor limits. Nothing is created unless every row and the limits pass. Requires status_page.manage.`,
    requestBody: {
      required: true,
      content: { 'application/json': { schema: asSchema(monitorImportSchema) } },
    },
    responses: {
      200: {
        description:
          'The rows as read, with what is wrong with each, and how many monitors were created',
        content: {
          'application/json': {
            schema: createItemResponseSchema(
              z.object({
                dryRun: z.boolean(),
                rows: z.array(MonitorImportRowSchema),
                errors: z.array(z.string()).meta({
                  description:
                    'What stops the whole file: unreadable, too many rows, over a plan limit',
                }),
                created: z.number(),
              }),
              'Monitor import result'
            ),
          },
        },
      },
      400: componentValidationErrorResponse,
      401: componentUnauthorizedResponse,
    },
  },
})

// Register GET+POST /status/components (deprecated — see /status/services)
registerPath(
  '/status/components',
  componentCollectionPath(
    'component',
    ' Deprecated: use the `/status/services` path — the workspace-facing name for a component is "service". This path keeps working unchanged.'
  )
)

// Register GET+PATCH /status/components/{componentId} (deprecated — see /status/services/{serviceId})
registerPath(
  '/status/components/{componentId}',
  componentDetailPath(
    'component',
    'componentId',
    ' Deprecated: use the `/status/services/{serviceId}` path — the workspace-facing name for a component is "service". This path keeps working unchanged.'
  )
)

// Register GET+POST /status/services
registerPath('/status/services', componentCollectionPath('service'))

// Register GET+PATCH /status/services/{serviceId}
registerPath('/status/services/{serviceId}', componentDetailPath('service', 'serviceId'))

// Register GET /status/incidents
registerPath('/status/incidents', {
  get: {
    tags: ['Status'],
    summary: 'List status incidents',
    description:
      'Returns incidents and scheduled maintenance windows (full admin detail). Requires the read:feedback scope and the status_page.publish or status_page.manage permission.',
    parameters: [
      { name: 'kind', in: 'query', schema: { type: 'string', enum: ['incident', 'maintenance'] } },
      {
        name: 'state',
        in: 'query',
        schema: { type: 'string', enum: ['active', 'resolved', 'all'] },
      },
      { name: 'cursor', in: 'query', schema: { type: 'string' } },
      { name: 'limit', in: 'query', schema: { type: 'integer', default: 20, maximum: 100 } },
    ],
    responses: {
      200: {
        description: 'List of status incidents',
        content: {
          'application/json': {
            schema: createPaginatedResponseSchema(StatusIncidentSchema, 'List of status incidents'),
          },
        },
      },
      401: {
        description: 'Unauthorized',
        content: { 'application/json': { schema: UnauthorizedErrorSchema } },
      },
      403: {
        description:
          'The key lacks the read:feedback scope, or its creator lacks both the status_page.publish and status_page.manage permissions',
        content: { 'application/json': { schema: ForbiddenErrorSchema } },
      },
    },
  },
})

// Register POST /status/incidents
registerPath('/status/incidents', {
  post: {
    tags: ['Status'],
    summary: 'Create a status incident or maintenance window',
    description: 'Publishes an incident/maintenance window and (by default) notifies subscribers',
    requestBody: {
      required: true,
      content: { 'application/json': { schema: asSchema(CreateStatusIncidentSchema) } },
    },
    responses: {
      201: {
        description: 'Status incident created',
        content: {
          'application/json': {
            schema: createItemResponseSchema(StatusIncidentSchema, 'Created status incident'),
          },
        },
      },
      400: {
        description: 'Validation error',
        content: { 'application/json': { schema: ValidationErrorSchema } },
      },
      401: {
        description: 'Unauthorized',
        content: { 'application/json': { schema: UnauthorizedErrorSchema } },
      },
    },
  },
})

// Register GET /status/incidents/{incidentId}
registerPath('/status/incidents/{incidentId}', {
  get: {
    tags: ['Status'],
    summary: 'Get a status incident',
    description:
      'Requires the read:feedback scope and the status_page.publish or status_page.manage permission.',
    parameters: [
      {
        name: 'incidentId',
        in: 'path',
        required: true,
        schema: { type: 'string' },
        description: 'Status incident ID',
      },
    ],
    responses: {
      200: {
        description: 'Status incident details',
        content: {
          'application/json': {
            schema: createItemResponseSchema(StatusIncidentSchema, 'Status incident details'),
          },
        },
      },
      401: {
        description: 'Unauthorized',
        content: { 'application/json': { schema: UnauthorizedErrorSchema } },
      },
      403: {
        description:
          'The key lacks the read:feedback scope, or its creator lacks both the status_page.publish and status_page.manage permissions',
        content: { 'application/json': { schema: ForbiddenErrorSchema } },
      },
      404: {
        description: 'Status incident not found',
        content: { 'application/json': { schema: NotFoundErrorSchema } },
      },
    },
  },
})

// Register POST /status/incidents/{incidentId}/updates
registerPath('/status/incidents/{incidentId}/updates', {
  post: {
    tags: ['Status'],
    summary: 'Post a status incident update',
    description:
      'Posts a new lifecycle update (status change). A terminal status releases affected components back to their own status unless skipRestore is set. notifySubscribers emails the update to subscribers; it defaults to on only for the update that resolves an emailed incident.',
    parameters: [
      {
        name: 'incidentId',
        in: 'path',
        required: true,
        schema: { type: 'string' },
        description: 'Status incident ID',
      },
    ],
    requestBody: {
      required: true,
      content: { 'application/json': { schema: asSchema(PostIncidentUpdateSchema) } },
    },
    responses: {
      201: {
        description: 'Status incident updated',
        content: {
          'application/json': {
            schema: createItemResponseSchema(StatusIncidentSchema, 'Updated status incident'),
          },
        },
      },
      400: {
        description: 'Validation error',
        content: { 'application/json': { schema: ValidationErrorSchema } },
      },
      401: {
        description: 'Unauthorized',
        content: { 'application/json': { schema: UnauthorizedErrorSchema } },
      },
      404: {
        description: 'Status incident not found',
        content: { 'application/json': { schema: NotFoundErrorSchema } },
      },
    },
  },
})
