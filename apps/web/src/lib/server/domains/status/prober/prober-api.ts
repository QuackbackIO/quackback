/**
 * The app's side of the HTTP interface for a prober in another place
 * (`/api/internal/prober/<method>`, wire shapes in `prober-api-wire.ts`).
 * That prober cannot reach any database: every method runs here, through
 * the same in-process backend a local prober uses (`prober-backend.ts`).
 *
 * **Who may call.** Each request names its source
 * (`X-Quackback-Prober-Source`) and carries that source's key
 * (`Authorization: Bearer <key>`). The source row must be an enabled probe
 * source holding the key's SHA-256 (`key_hash`); the compare is constant
 * time, and an unknown source costs the same as a wrong key. The sources'
 * hashes are read together and kept `KEYS_TTL_MS`, and read again at most
 * every `KEYS_RETRY_MS` when a key does not match, so a new, rotated or
 * disabled key takes effect within seconds and no stream of wrong keys costs
 * more than that one read. The request
 * then acts for that source only: the id in the header is the one every
 * lease, verdict and flush is written under, and nothing in the body can
 * name another. Terminating mutual TLS in front of the app adds a second
 * factor without any change here.
 *
 * **What a source can reach.**
 * - Assignments, with decrypted check config, only for workspaces on shards
 *   whose lease the caller holds live, checked against the stored lease
 *   token. The epoch stamped into a workspace's fence is the stored one,
 *   never one the caller sent, so a request cannot fence a source out.
 * - Verdicts and fresh check answers only under the stored lease of the
 *   workspace's shard; a verdict whose lease has lapsed is written as from
 *   an unavailable source, as in process.
 * - Flushes, fenced by epoch and `flushed_through` in the workspace, as in
 *   process: a prober flushes once more after it gives its leases up.
 * - Only this source's monitors: assignments are filtered by source, and a
 *   verdict for a monitor not checked from it writes nothing.
 * - On a pooled deployment, only workspaces in the monitoring index, so a
 *   request never opens a database that has no monitor.
 *
 * **Limits.** Nothing done by other callers can refuse a request with the
 * right key: there is no budget per address, since keys are 32 bytes or
 * more of randomness and a wrong one costs no database read. An
 * authenticated source has its own budget, sized for a fresh claim that
 * re-asserts every Down at once. Bodies are capped per method.
 *
 * **Audit.** Refusals (a few per caller address every 10 s), claims,
 * releases and breaker openings are logged with the source id and caller
 * address (`component: prober-api`); routine calls at debug. Keys, check
 * config and secrets are never logged.
 */
import { createHash, timingSafeEqual } from 'node:crypto'
import type { z } from 'zod'
import { logger } from '@/lib/server/logger'
import { getClientIp } from '@/lib/server/domains/api/rate-limit'
import { readTextBodyWithLimit } from '@/lib/server/utils/read-body'
import { SINGLE_WORKSPACE_KEY } from '@/lib/server/workspaces/after-commit'
import { InboundRateBudget } from '../monitor/inbound-alert'
import { createInProcessBackend, type ProberBackend } from './prober-backend'
import type { ProberDiscovery } from './prober-discovery'
import type { FreshCheckRequest } from './prober-fresh-check'
import type { HeldGrant, LeaseGrant } from './prober-lease'
import type { LocalProberState } from './prober-local'
import type { SourceKeyRow, WorkspaceMonitoringRow } from './prober-registry'
import { shardForWorkspace } from './prober-schedule'
import {
  PROBER_API_MAX_BODY_BYTES,
  PROBER_API_METHODS,
  PROBER_SOURCE_HEADER,
  assignmentsRequestSchema,
  breakerRequestSchema,
  flushRequestSchema,
  freshChecksRequestSchema,
  leaseRequestSchema,
  sourceIdSchema,
  verdictRequestSchema,
  workspacesRequestSchema,
  type ProberApiMethod,
} from './prober-api-wire'

const log = logger.child({ component: 'prober-api' })

/** A key: long, random, and nothing that needs escaping in a header. */
const KEY_PATTERN = /^[A-Za-z0-9._~+/=-]{32,256}$/
/** Compared against when the source has no usable key, so every refusal costs the same. */
const NO_HASH = '0'.repeat(64)
/** How long the monitoring index is trusted when checking a workspace key (pooled). */
const INDEX_TTL_MS = 15_000
/** How long the sources' key hashes are trusted. */
export const KEYS_TTL_MS = 30_000
/** The soonest the key hashes are read again because a key did not match. */
export const KEYS_RETRY_MS = 5_000

export function hashProberKey(key: string): string {
  return createHash('sha256').update(key).digest('hex')
}

export interface ProberApiDeps {
  state: LocalProberState
  /** The caller's address; the deployment's trusted client address by default. */
  clientIp?: (request: Request) => string
  /** Calls per authenticated source: a burst of 1,000, then 100 a second. */
  sourceBudget?: InboundRateBudget
  now?: () => number
}

export interface ProberApi {
  handle(method: string, request: Request): Promise<Response>
}

type Refusal = { status: number; error: string; retryAfter?: number }

function json(status: number, body: unknown, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...extra },
  })
}

function refuse(refusal: Refusal): Response {
  return json(
    refusal.status,
    { error: refusal.error },
    refusal.retryAfter ? { 'retry-after': String(refusal.retryAfter) } : {}
  )
}

function bearer(request: Request): string | null {
  const match = /^Bearer\s+(\S+)$/i.exec(request.headers.get('authorization')?.trim() ?? '')
  return match ? match[1] : null
}

function hashesMatch(a: string, b: string): boolean {
  const left = Buffer.from(a, 'hex')
  const right = Buffer.from(b, 'hex')
  return left.length === 32 && right.length === 32 && timingSafeEqual(left, right)
}

export function createProberApi(deps: ProberApiDeps): ProberApi {
  const { state } = deps
  const now = deps.now ?? Date.now
  const sourceBudget = deps.sourceBudget ?? new InboundRateBudget(1_000, 10)
  // A few refusal lines per caller address every 10 s, so a flood of wrong
  // keys cannot flood the log.
  const refusalLog = new InboundRateBudget(5, 10_000)
  let keys: { at: number; rows: Map<string, SourceKeyRow> } | null = null
  let index: { at: number; rows: WorkspaceMonitoringRow[] } | null = null

  async function monitoredWorkspaces(fresh = false): Promise<WorkspaceMonitoringRow[]> {
    if (!index || fresh || now() - index.at >= INDEX_TTL_MS) {
      index = { at: now(), rows: await state.listWorkspaces() }
    }
    return index.rows
  }

  /** Whether a workspace key names a workspace this deployment checks. */
  async function knownWorkspace(workspaceKey: string): Promise<boolean> {
    if (!state.pooled) return workspaceKey === SINGLE_WORKSPACE_KEY
    const has = (rows: WorkspaceMonitoringRow[]) =>
      rows.some((r) => r.workspaceKey === workspaceKey)
    if (has(await monitoredWorkspaces())) return true
    // Joined the index since the last read.
    return index !== null && now() - index.at > 1_000 && has(await monitoredWorkspaces(true))
  }

  const discovery: ProberDiscovery = {
    workspaces: async () => (await monitoredWorkspaces()).map((r) => r.workspaceKey),
    hasMonitors: async () => (await monitoredWorkspaces()).length > 0,
  }

  function backendFor(sourceId: string, owner = 'remote'): ProberBackend {
    return createInProcessBackend({
      sourceId,
      owner,
      leaseStore: state.leaseStore,
      registry: state.registry,
      discovery,
      scoped: state.scoped,
    })
  }

  async function shardCountOf(sourceId: string): Promise<number> {
    const source = (await state.registry.listSources()).find((s) => s.id === sourceId)
    return source?.shardCount ?? 0
  }

  /** The caller's grants that the store still holds, with stored epochs. */
  async function heldLive(sourceId: string, grants: readonly LeaseGrant[]): Promise<HeldGrant[]> {
    return (await state.leaseStore.held(sourceId, grants)).filter((g) => g.live)
  }

  /** The stored lease behind `grant`, when it is this workspace's shard's. */
  async function workspaceGrant(
    sourceId: string,
    workspaceKey: string,
    grant: LeaseGrant
  ): Promise<HeldGrant | null> {
    const [held] = await state.leaseStore.held(sourceId, [grant])
    if (!held) return null
    const shardCount = await shardCountOf(sourceId)
    return shardCount > 0 && shardForWorkspace(workspaceKey, shardCount) === held.shard
      ? held
      : null
  }

  async function keyRows(): Promise<Map<string, SourceKeyRow>> {
    if (!keys || now() - keys.at >= KEYS_TTL_MS) {
      keys = { at: now(), rows: new Map((await state.sourceKeys()).map((r) => [r.id, r])) }
    }
    return keys.rows
  }

  function keyMatches(row: SourceKeyRow | undefined, key: string): boolean {
    const usable = !!row && row.enabled && row.kind === 'probe' && row.keyHash !== null
    const matches = hashesMatch(hashProberKey(key), usable ? row.keyHash! : NO_HASH)
    return usable && matches
  }

  /** The source the request authenticates as, or null. */
  async function authenticate(request: Request): Promise<string | null> {
    const sourceId = sourceIdSchema.safeParse(request.headers.get(PROBER_SOURCE_HEADER))
    const key = bearer(request)
    if (!sourceId.success || !key || !KEY_PATTERN.test(key)) return null
    if (keyMatches((await keyRows()).get(sourceId.data), key)) return sourceId.data
    // A key added or rotated since the last read.
    if (keys && now() - keys.at >= KEYS_RETRY_MS) {
      keys = null
      if (keyMatches((await keyRows()).get(sourceId.data), key)) return sourceId.data
    }
    return null
  }

  async function dispatch(
    method: ProberApiMethod,
    sourceId: string,
    body: unknown,
    ip: string
  ): Promise<Response> {
    const audit = { sourceId, ip, method }
    const parse = <S extends z.ZodType>(schema: S): z.infer<S> | null => {
      const parsed = schema.safeParse(body)
      return parsed.success ? parsed.data : null
    }

    switch (method) {
      case 'lease': {
        const input = parse(leaseRequestSchema)
        if (!input) return refuse({ status: 400, error: 'invalid' })
        const backend = backendFor(sourceId, input.owner)
        if (input.op === 'claim') {
          const claimed = await backend.lease.claim()
          if (claimed.grants.length > 0) {
            log.info(
              {
                ...audit,
                owner: input.owner,
                shards: claimed.grants.map((g) => [g.shard, g.epoch]),
              },
              'remote prober claimed shards'
            )
          }
          return json(200, claimed)
        }
        if (input.op === 'renew') {
          return json(200, { grants: await backend.lease.renew(input.grants) })
        }
        await backend.lease.release(input.grants)
        log.info(
          { ...audit, owner: input.owner, shards: input.grants.map((g) => g.shard) },
          'remote prober released shards'
        )
        return json(200, {})
      }

      case 'workspaces': {
        const input = parse(workspacesRequestSchema)
        if (!input) return refuse({ status: 400, error: 'invalid' })
        const held = await heldLive(sourceId, input.grants)
        const shardCount = held.length > 0 ? await shardCountOf(sourceId) : 0
        const shards = new Set(held.map((g) => g.shard))
        const rows =
          shardCount > 0
            ? (await monitoredWorkspaces()).filter((r) =>
                shards.has(shardForWorkspace(r.workspaceKey, shardCount))
              )
            : []
        return json(200, { pooled: state.pooled, workspaces: rows })
      }

      case 'assignments': {
        const input = parse(assignmentsRequestSchema)
        if (!input) return refuse({ status: 400, error: 'invalid' })
        if (input.workspaceKey !== undefined && !(await knownWorkspace(input.workspaceKey))) {
          return json(200, { results: [] })
        }
        const held = await heldLive(sourceId, input.grants)
        if (held.length === 0) return json(200, { results: [] })
        const shardCount = await shardCountOf(sourceId)
        if (shardCount === 0) return json(200, { results: [] })
        const results = await backendFor(sourceId).assignments({
          shardCount,
          grants: held.map(({ shard, epoch, token }) => ({ shard, epoch, token })),
          workspaceKey: input.workspaceKey,
        })
        log.debug(
          {
            ...audit,
            workspaces: results.length,
            monitors: results.reduce((n, r) => n + r.monitors.length, 0),
          },
          'remote prober loaded its assignments'
        )
        return json(200, { results })
      }

      case 'verdict': {
        const input = parse(verdictRequestSchema)
        if (!input) return refuse({ status: 400, error: 'invalid' })
        if (!(await knownWorkspace(input.workspaceKey))) {
          return refuse({ status: 404, error: 'unknown_workspace' })
        }
        const held = await workspaceGrant(sourceId, input.workspaceKey, input.grant)
        // The lease was taken over: as a stale owner in process, write nothing.
        if (!held) return json(200, { written: false, reason: 'stale_epoch' })
        const result = await backendFor(sourceId).recordSourceVerdict(input.workspaceKey, {
          ...input.verdict,
          sourceId,
          leaseLive: input.verdict.leaseLive && held.live,
        })
        log.debug({ ...audit, verdict: input.verdict.verdict, result }, 'remote prober verdict')
        return json(200, result)
      }

      case 'breaker': {
        const input = parse(breakerRequestSchema)
        if (!input) return refuse({ status: 400, error: 'invalid' })
        const backend = backendFor(sourceId)
        if (input.op === 'open') {
          const openUntil = await backend.breaker.open(input.holdMs)
          log.info({ ...audit, openUntil }, 'remote prober opened its circuit breaker')
          return json(200, { openUntil })
        }
        return json(200, { openUntil: await backend.breaker.openUntil() })
      }

      case 'flush': {
        const input = parse(flushRequestSchema)
        if (!input) return refuse({ status: 400, error: 'invalid' })
        if (!(await knownWorkspace(input.workspaceKey))) {
          return refuse({ status: 404, error: 'unknown_workspace' })
        }
        const result = await backendFor(sourceId).flush(
          input.workspaceKey,
          input.batch,
          input.retry
        )
        log.debug({ ...audit, result }, 'remote prober flushed')
        return json(200, { result })
      }

      case 'fresh-checks': {
        const input = parse(freshChecksRequestSchema)
        if (!input) return refuse({ status: 400, error: 'invalid' })
        if (!(await knownWorkspace(input.workspaceKey))) {
          return refuse({ status: 404, error: 'unknown_workspace' })
        }
        const held = await workspaceGrant(sourceId, input.workspaceKey, input.grant)
        if (!held?.live) {
          return input.op === 'pending'
            ? json(200, { requests: [] })
            : refuse({ status: 409, error: 'not_held' })
        }
        const backend = backendFor(sourceId)
        if (input.op === 'pending') {
          return json(200, { requests: await backend.freshChecks.pending(input.workspaceKey) })
        }
        const request: FreshCheckRequest = input.request
        await backend.freshChecks.answer(input.workspaceKey, request, input.outcome)
        return json(200, { requests: [] })
      }
    }
  }

  return {
    async handle(method, request) {
      if (!(PROBER_API_METHODS as readonly string[]).includes(method)) {
        return refuse({ status: 404, error: 'not_found' })
      }
      const ip = (deps.clientIp ?? getClientIp)(request)
      let sourceId: string | null
      try {
        sourceId = await authenticate(request)
      } catch (err) {
        log.error({ err, method }, 'prober API could not read the source keys')
        return refuse({ status: 503, error: 'unavailable', retryAfter: 5 })
      }
      if (sourceId === null) {
        if (refusalLog.take(ip, now())) {
          log.warn(
            {
              method,
              ip,
              claimedSource: request.headers.get(PROBER_SOURCE_HEADER)?.slice(0, 64) ?? null,
            },
            'prober API request refused'
          )
        }
        return refuse({ status: 401, error: 'unauthorized' })
      }
      if (!sourceBudget.take(`source:${sourceId}`, now())) {
        log.warn({ method, ip, sourceId }, 'prober API rate limit reached')
        return refuse({ status: 429, error: 'rate_limited', retryAfter: 1 })
      }
      const api = method as ProberApiMethod
      let body: unknown
      try {
        const text = await readTextBodyWithLimit(request, PROBER_API_MAX_BODY_BYTES[api])
        if (text === null) return refuse({ status: 413, error: 'too_large' })
        body = JSON.parse(text)
      } catch {
        return refuse({ status: 400, error: 'invalid' })
      }
      try {
        return await dispatch(api, sourceId, body, ip)
      } catch (err) {
        log.error({ err, method, sourceId }, 'prober API request failed')
        return refuse({ status: 503, error: 'unavailable', retryAfter: 5 })
      }
    },
  }
}

let api: ProberApi | null = null

/** The deployment's prober API, built on first use. */
export async function proberApi(): Promise<ProberApi> {
  if (!api) {
    const { localProberState } = await import('./prober-local')
    api = createProberApi({ state: localProberState() })
  }
  return api
}
