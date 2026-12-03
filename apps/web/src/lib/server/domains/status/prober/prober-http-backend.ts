/**
 * The prober backend for a prober in another place: every method is a POST
 * to the app's HTTP interface (`prober-api.ts`, wire shapes in
 * `prober-api-wire.ts`), so this process needs no database and no
 * `SECRET_KEY`. The runtime (`prober-runtime.ts`) is the same one a local
 * prober runs.
 *
 * - Each request carries the source's key and id, and fails after
 *   `timeoutMs`: the lease tick waits on it, and a renew that hangs must not
 *   outlast the lease. A failed request throws, so the runtime keeps a flush
 *   to send again and a verdict to write on the next check.
 * - The backend remembers the grants it was given, so a verdict or a fresh
 *   check answer names the lease of the workspace's shard, which the app
 *   checks against the stored one.
 * - The API URL must be https, except on a loopback host. A client
 *   certificate (`QUACKBACK_PROBER_TLS_CERT`, `_KEY`, `_CA`, file paths) is
 *   presented when set, for an endpoint behind mutual TLS.
 */
import type { z } from 'zod'
import { readFileSync } from 'node:fs'
import type { ProberBackend, ProberVerdict, ProberVerdictResult } from './prober-backend'
import type { FreshCheckAnswer, FreshCheckRequest } from './prober-fresh-check'
import type { ClaimResult, LeaseGrant } from './prober-lease'
import type { MonitorAssignment } from './prober-assignments'
import { shardForWorkspace } from './prober-schedule'
import {
  PROBER_API_PATH,
  PROBER_SOURCE_HEADER,
  assignmentsResponseSchema,
  breakerResponseSchema,
  claimResponseSchema,
  emptyResponseSchema,
  flushResponseSchema,
  freshChecksResponseSchema,
  grantsResponseSchema,
  verdictResponseSchema,
  workspacesResponseSchema,
  type ProberApiMethod,
} from './prober-api-wire'

export const DEFAULT_PROBER_API_TIMEOUT_MS = 8_000

/** A client certificate to present, for an endpoint behind mutual TLS. */
export interface ProberClientTls {
  cert: string
  key: string
  ca?: string
}

export interface HttpBackendOptions {
  /** The app's base URL, e.g. https://status.example.com. */
  apiUrl: string
  sourceId: string
  key: string
  owner: string
  fetch?: typeof fetch
  timeoutMs?: number
  tls?: ProberClientTls | null
}

export interface ProberWorkspaceIndex {
  pooled: boolean
  workspaces: Array<{ workspaceKey: string; configRevision: number }>
}

export interface HttpProberBackend extends ProberBackend {
  /** The workspaces on the shards this prober holds, and whether the app is pooled. */
  workspaces(): Promise<ProberWorkspaceIndex>
}

/** A request the app refused or could not answer. */
export class ProberApiError extends Error {
  constructor(
    readonly method: ProberApiMethod,
    readonly status: number,
    readonly code: string | null
  ) {
    super(`prober API ${method} answered ${status}${code ? ` (${code})` : ''}`)
    this.name = 'ProberApiError'
  }
}

const LOOPBACK = /^(localhost|127(?:\.\d{1,3}){3}|\[::1\]|[a-z0-9.-]+\.localhost)$/i

/** The API's base URL, or an error naming what is wrong with it. */
export function parseProberApiUrl(raw: string): URL {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw new Error('QUACKBACK_PROBER_API_URL is not a URL')
  }
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && LOOPBACK.test(url.hostname))) {
    throw new Error('QUACKBACK_PROBER_API_URL must be https (http only on a loopback host)')
  }
  if (url.username || url.password) {
    throw new Error('QUACKBACK_PROBER_API_URL must not carry credentials')
  }
  return url
}

/** The client certificate from `QUACKBACK_PROBER_TLS_CERT`, `_KEY` and `_CA`, when set. */
export function proberClientTls(env: NodeJS.ProcessEnv = process.env): ProberClientTls | null {
  const certPath = env.QUACKBACK_PROBER_TLS_CERT?.trim()
  const keyPath = env.QUACKBACK_PROBER_TLS_KEY?.trim()
  const caPath = env.QUACKBACK_PROBER_TLS_CA?.trim()
  if (!certPath && !keyPath) return null
  if (!certPath || !keyPath) {
    throw new Error('Set both QUACKBACK_PROBER_TLS_CERT and QUACKBACK_PROBER_TLS_KEY, or neither')
  }
  return {
    cert: readFileSync(certPath, 'utf8'),
    key: readFileSync(keyPath, 'utf8'),
    ...(caPath ? { ca: readFileSync(caPath, 'utf8') } : {}),
  }
}

export function createHttpBackend(options: HttpBackendOptions): HttpProberBackend {
  const base = parseProberApiUrl(options.apiUrl)
  const fetcher = options.fetch ?? fetch
  const timeoutMs = options.timeoutMs ?? DEFAULT_PROBER_API_TIMEOUT_MS
  const { sourceId, owner } = options
  /** The grants this prober holds, by shard, as last claimed or renewed. */
  const held = new Map<number, LeaseGrant>()
  let shardCount = 0

  async function call<S extends z.ZodType>(
    method: ProberApiMethod,
    body: unknown,
    schema: S
  ): Promise<z.infer<S>> {
    const url = new URL(`${PROBER_API_PATH}${method}`, base)
    const init: RequestInit & { tls?: ProberClientTls } = {
      method: 'POST',
      headers: {
        authorization: `Bearer ${options.key}`,
        [PROBER_SOURCE_HEADER]: sourceId,
        'content-type': 'application/json',
      },
      body: JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
      ...(options.tls ? { tls: options.tls } : {}),
    }
    const response = await fetcher(url, init)
    const text = await response.text()
    if (!response.ok) {
      let code: string | null = null
      try {
        code = (JSON.parse(text) as { error?: string }).error ?? null
      } catch {
        code = null
      }
      throw new ProberApiError(method, response.status, code)
    }
    return schema.parse(JSON.parse(text))
  }

  /** The grant of the shard `workspaceKey` is on, when this prober holds it. */
  function grantFor(workspaceKey: string): LeaseGrant | null {
    if (shardCount < 1) return null
    return held.get(shardForWorkspace(workspaceKey, shardCount)) ?? null
  }

  return {
    sourceId,

    lease: {
      async claim(): Promise<ClaimResult> {
        const claimed = await call('lease', { op: 'claim', owner }, claimResponseSchema)
        shardCount = claimed.shardCount
        for (const grant of claimed.grants) held.set(grant.shard, grant)
        return claimed
      },
      async renew(grants) {
        const { grants: kept } = await call(
          'lease',
          { op: 'renew', owner, grants },
          grantsResponseSchema
        )
        const keptShards = new Set(kept.map((g) => g.shard))
        for (const grant of grants) {
          if (!keptShards.has(grant.shard) && held.get(grant.shard)?.token === grant.token) {
            held.delete(grant.shard)
          }
        }
        return kept
      },
      async release(grants) {
        for (const grant of grants) {
          if (held.get(grant.shard)?.token === grant.token) held.delete(grant.shard)
        }
        await call('lease', { op: 'release', owner, grants }, emptyResponseSchema)
      },
    },

    async assignments({ shardCount: count, grants, workspaceKey }) {
      const { results } = await call(
        'assignments',
        { shardCount: count, grants, ...(workspaceKey !== undefined ? { workspaceKey } : {}) },
        assignmentsResponseSchema
      )
      return results.map((r) => ({ ...r, monitors: r.monitors as MonitorAssignment[] }))
    },

    async recordSourceVerdict(workspaceKey, verdict: ProberVerdict): Promise<ProberVerdictResult> {
      const grant = grantFor(workspaceKey)
      if (!grant) return { written: false, reason: 'stale_epoch' }
      const { sourceId: _own, ...rest } = verdict
      const result = await call(
        'verdict',
        { workspaceKey, grant, verdict: rest },
        verdictResponseSchema
      )
      return result as ProberVerdictResult
    },

    breaker: {
      open: async (holdMs) =>
        (await call('breaker', { op: 'open', holdMs }, breakerResponseSchema)).openUntil,
      openUntil: async () =>
        (await call('breaker', { op: 'read' }, breakerResponseSchema)).openUntil,
    },

    async flush(workspaceKey, batch, retry) {
      return (await call('flush', { workspaceKey, batch, retry }, flushResponseSchema)).result
    },

    freshChecks: {
      async pending(workspaceKey): Promise<FreshCheckRequest[]> {
        const grant = grantFor(workspaceKey)
        if (!grant) return []
        const { requests } = await call(
          'fresh-checks',
          { op: 'pending', workspaceKey, grant },
          freshChecksResponseSchema
        )
        return requests
      },
      async answer(workspaceKey, request: FreshCheckRequest, outcome: FreshCheckAnswer) {
        const grant = grantFor(workspaceKey)
        if (!grant) return
        await call(
          'fresh-checks',
          { op: 'answer', workspaceKey, grant, request, outcome },
          freshChecksResponseSchema
        )
      },
    },

    async workspaces() {
      return call('workspaces', { grants: [...held.values()] }, workspacesResponseSchema)
    },
  }
}
