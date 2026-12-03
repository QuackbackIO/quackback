/**
 * The HTTP interface between a prober in another place and the app
 * (`/api/internal/prober/<method>`): one POST per backend method, JSON in
 * and out, each body checked against the schemas here on both sides. Dates
 * travel as ISO strings and are read back into `Date`s.
 *
 * Every request carries the source's key (`Authorization: Bearer <key>`)
 * and its id (`X-Quackback-Prober-Source`). The source a request acts for
 * is always that authenticated id, never anything in the body.
 */
import { z } from 'zod'
import { typeIdSchema } from '@quackback/ids/zod'
import {
  dnsProbeInputSchema,
  monitorProbeInputSchema,
  portProbeInputSchema,
} from '@/lib/shared/status-monitor-probe'

import {
  PROBER_API_METHODS,
  PROBER_API_PATH,
  PROBER_SOURCE_HEADER,
  type ProberApiMethod,
} from './prober-api-paths'

export { PROBER_API_METHODS, PROBER_API_PATH, PROBER_SOURCE_HEADER, type ProberApiMethod }

/** The largest body a method accepts: a flush carries a workspace's counts and failures. */
export const PROBER_API_MAX_BODY_BYTES: Record<ProberApiMethod, number> = {
  lease: 64 * 1024,
  workspaces: 64 * 1024,
  assignments: 64 * 1024,
  verdict: 64 * 1024,
  breaker: 4 * 1024,
  flush: 4 * 1024 * 1024,
  'fresh-checks': 16 * 1024,
}

/** A source id, as `status_monitor_sources.id` holds it. */
export const sourceIdSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[a-z0-9][a-z0-9_-]*$/)

const MAX_SHARDS = 1024
const MAX_GRANTS = 64
const date = z.coerce.date()

const grantSchema = z.strictObject({
  shard: z.number().int().min(0).max(MAX_SHARDS),
  epoch: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  token: z.uuid(),
})
const grantsSchema = z.array(grantSchema).max(MAX_GRANTS)
const ownerSchema = z
  .string()
  .min(1)
  .max(200)
  .regex(/^[\w.:@-]+$/)
const workspaceKeySchema = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[\w.:-]+$/)
const componentIdSchema = typeIdSchema('status_component')

// ---- lease ---------------------------------------------------------------

export const leaseRequestSchema = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('claim'), owner: ownerSchema }),
  z.strictObject({ op: z.literal('renew'), owner: ownerSchema, grants: grantsSchema }),
  z.strictObject({ op: z.literal('release'), owner: ownerSchema, grants: grantsSchema }),
])
export const claimResponseSchema = z.object({
  shardCount: z.number().int().min(0).max(MAX_SHARDS),
  grants: grantsSchema,
})
export const grantsResponseSchema = z.object({ grants: grantsSchema })
export const emptyResponseSchema = z.object({})

// ---- workspaces ----------------------------------------------------------

/** The workspaces on the shards the caller holds, with their config revisions. */
export const workspacesRequestSchema = z.strictObject({ grants: grantsSchema })
export const workspacesResponseSchema = z.object({
  /** Whether the app is pooled: a remote prober then reloads by the revisions here. */
  pooled: z.boolean(),
  workspaces: z
    .array(z.object({ workspaceKey: workspaceKeySchema, configRevision: z.number().int() }))
    .max(100_000),
})

// ---- assignments ---------------------------------------------------------

export const assignmentsRequestSchema = z.strictObject({
  shardCount: z.number().int().min(1).max(MAX_SHARDS),
  grants: grantsSchema,
  workspaceKey: workspaceKeySchema.optional(),
})

// The stored config's own bounds, with room for the sealed headers next to
// the plain ones.
const httpProbeSchema = monitorProbeInputSchema.extend({
  headers: monitorProbeInputSchema.shape.headers.unwrap().max(40).optional(),
})
const monitorProbeSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('http'), request: httpProbeSchema }),
  z.object({ type: z.literal('port'), request: portProbeInputSchema }),
  z.object({ type: z.literal('dns'), request: dnsProbeInputSchema }),
])

export const assignmentsResponseSchema = z.object({
  results: z
    .array(
      z.object({
        workspaceKey: workspaceKeySchema,
        shard: z.number().int().min(0),
        epoch: z.number().int().min(0),
        status: z.enum(['ok', 'fenced', 'error']),
        monitors: z
          .array(
            z.object({
              componentId: componentIdSchema,
              configRevision: z.number().int(),
              intervalMs: z.number().int().positive(),
              probe: monitorProbeSchema,
              fingerprint: z.string().max(128),
            })
          )
          .max(10_000),
      })
    )
    .max(100_000),
})

// ---- verdict -------------------------------------------------------------

const sampleSchema = z.strictObject({
  method: z.string().max(16),
  url: z.string().max(4096),
  statusLine: z.string().max(1024).nullable().optional(),
  headers: z.record(z.string().max(256), z.string().max(4096)).optional(),
  bodyExcerpt: z.string().max(8192).nullable().optional(),
})
const rootCauseSchema = z.string().max(1000).nullable()

export const verdictRequestSchema = z.strictObject({
  workspaceKey: workspaceKeySchema,
  /** The lease of the workspace's shard the verdict is written under. */
  grant: grantSchema,
  verdict: z.strictObject({
    componentId: componentIdSchema,
    verdict: z.enum(['up', 'down']),
    epoch: z.number().int().min(0),
    configRevision: z.number().int(),
    observedAt: date,
    firstFailedAt: date.nullable(),
    rootCause: rootCauseSchema,
    sample: sampleSchema.nullable(),
    leaseLive: z.boolean(),
  }),
})
export const verdictResponseSchema = z.union([
  z.object({
    written: z.literal(true),
    transition: z.enum(['down', 'up']).nullable(),
    downtimeId: z.string().max(64).nullable(),
  }),
  z.object({
    written: z.literal(false),
    reason: z.enum([
      'stale_epoch',
      'stale_config',
      'not_monitored',
      'source_not_assigned',
      'stale_ping',
      'breaker_open',
    ]),
  }),
])

// ---- breaker -------------------------------------------------------------

export const breakerRequestSchema = z.discriminatedUnion('op', [
  // At most a day: a breaker is held while its condition holds, a few minutes at a time.
  z.strictObject({ op: z.literal('open'), holdMs: z.number().int().min(1).max(86_400_000) }),
  z.strictObject({ op: z.literal('read') }),
])
export const breakerResponseSchema = z.object({ openUntil: date.nullable() })

// ---- flush ---------------------------------------------------------------

const countsSchema = z.strictObject({
  checks: z.number().int().min(0),
  failures: z.number().int().min(0),
  latencyCount: z.number().int().min(0),
  latencySumMs: z.number().min(0),
  latencyMaxMs: z.number().min(0),
  latencyBuckets: z.array(z.number().int().min(0)).max(64),
})

export const flushRequestSchema = z.strictObject({
  workspaceKey: workspaceKeySchema,
  retry: z.boolean(),
  batch: z.strictObject({
    epoch: z.number().int().min(0),
    through: date,
    rollups: z
      .array(
        z.strictObject({ componentId: componentIdSchema, bucketStart: date, counts: countsSchema })
      )
      .max(50_000),
    lastChecks: z
      .array(
        z.strictObject({
          componentId: componentIdSchema,
          checkedAt: date,
          latencyMs: z.number().int().min(0),
          error: z.string().max(1000).nullable(),
          certExpiresAt: date.nullable().optional(),
        })
      )
      .max(10_000),
    failures: z
      .array(
        z.strictObject({
          componentId: componentIdSchema,
          checkedAt: date,
          latencyMs: z.number().min(0),
          statusCode: z.number().int().nullable(),
          rootCause: rootCauseSchema,
          sample: sampleSchema.nullable(),
        })
      )
      .max(10_000),
  }),
})
export const flushResponseSchema = z.object({
  result: z.enum(['written', 'already_flushed', 'stale_epoch']),
})

// ---- fresh checks --------------------------------------------------------

const freshCheckRequestSchema = z.strictObject({
  componentId: componentIdSchema,
  configRevision: z.number().int(),
  requestedAt: date,
})

export const freshChecksRequestSchema = z.discriminatedUnion('op', [
  z.strictObject({
    op: z.literal('pending'),
    workspaceKey: workspaceKeySchema,
    grant: grantSchema,
  }),
  z.strictObject({
    op: z.literal('answer'),
    workspaceKey: workspaceKeySchema,
    grant: grantSchema,
    request: freshCheckRequestSchema,
    outcome: z.enum(['up', 'down', 'not_checked']),
  }),
])
export const freshChecksResponseSchema = z.object({
  requests: z.array(freshCheckRequestSchema).max(10_000),
})
