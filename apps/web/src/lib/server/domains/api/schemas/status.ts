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
import { ForbiddenErrorSchema } from './errors'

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

const StatusComponentSchema = z.object({
  id: TypeIdSchema.meta({ example: 'status_component_01h455vb4pex5vsknk084sn02q' }),
  groupId: TypeIdSchema.nullable(),
  name: z.string().meta({ example: 'API' }),
  description: z.string().nullable(),
  status: ComponentStatusSchema,
  position: z.number(),
  showUptime: z.boolean(),
  segmentIds: z.array(z.string()),
})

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
  })
  .meta({ description: 'Create status component request body' })

const UpdateStatusComponentSchema = z
  .object({
    name: z.string().min(1).max(200).optional(),
    description: z.string().max(2000).nullable().optional(),
    groupId: z.string().nullable().optional(),
    showUptime: z.boolean().optional(),
    segmentIds: z.array(z.string()).optional(),
    status: ComponentStatusSchema.optional().meta({
      description:
        'Sets the status of a manual monitor, which the page shows unless an open incident or running maintenance is worse. It stays when they end. A checked monitor takes its status from its check and refuses this with 409 MONITOR_CONTROLLED.',
    }),
  })
  .meta({ description: 'Update status component request body (all fields optional)' })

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
      code: z.literal('MONITOR_CONTROLLED'),
      message: z.string(),
    }),
  })
  .meta({ description: "A checked monitor's status comes from its check" })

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
      description: `Returns all status ${label}s (grouped and ungrouped), flattened.${componentReadRequirement}${deprecatedNote ?? ''}`,
      ...deprecated,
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
      description: `Create a new status ${label}. Subject to the plan’s maxStatusComponents limit.${deprecatedNote ?? ''}`,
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
      description: `Updates metadata and/or the status of a manual monitor. A checked monitor refuses \`status\` with 409 \`MONITOR_CONTROLLED\`, and nothing in the request is applied.${deprecatedNote ?? ''}`,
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
        404: componentNotFoundResponse(label),
        409: {
          description: `The ${label} is a checked monitor, whose status comes from its check`,
          content: { 'application/json': { schema: MonitorControlledErrorSchema } },
        },
      },
    },
  }
}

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
