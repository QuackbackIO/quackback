/**
 * Workspace resolution middleware — the Host header decides the database.
 *
 * Registered immediately after `request-context.ts` and **before** everything
 * else, CSRF included. That ordering is the whole point of the piece:
 * `request-context.ts` has always enriched `workspace_key` "once auth resolves", but
 * auth resolution is itself full of `db.query.*` calls, so a workspace decided at
 * that moment is decided long after the connection it was supposed to choose.
 * This runs first, touches only the control database, and hands everything
 * downstream a workspace that is already verified.
 *
 * Under `QUACKBACK_TENANCY=single` this is a pass-through and the process
 * behaves exactly as it always has.
 *
 * ## What happens on each failure
 *
 * | Outcome | Status | Database touched |
 * | --- | --- | --- |
 * | `unknown_host` — no record claims this hostname | 404, "no workspace here" page | none |
 * | `other_fleet` — the record is served by another fleet | 503 + `Retry-After: 60` | none |
 * | `registry_unavailable` — not in the fleet directory, and the control database is failing | 503 + `Retry-After: 60` | none |
 * | `redirect` — obsolete friendly platform hostname | 308 for GET/HEAD, 409 otherwise; an integration webhook is served by the destination when this process serves it | none; a webhook opens the destination's |
 * | `suspended` because deleted — in its restore window | 404, "isn't available" page | none |
 * | `suspended` for a policy removal — fraud, spam, prohibited content | 404, "suspended" page with a scam warning | none |
 * | `suspended` for a legal request | 404, "no workspace here" page | none |
 * | `suspended` for maintenance | 503 + `Retry-After: 60`, "back in a few minutes" page | none |
 * | `suspended` for any other reason — paused | 503 + `Retry-After`, "paused" page; the reason is never shown | none |
 * | `deleting` — teardown in flight | 410, "isn't available" page | none |
 * | `invalid` — a record exists but fails the contract | 503, alert | none |
 * | `refused` — the database is not the one the record named | 503, alert | one query |
 * | `refused[app_below_floor]` — right database, this build too old for it | 503 + `Retry-After`, error | one query |
 * | `refused[schema_below_floor]` — right database, schema too old for this build | 503 + `Retry-After`, warn | one query |
 * | `refused[schema_floor_misconfigured]` — this process's own MIN_SCHEMA_VERSION is unresolvable | 503, alert | none |
 * | `refused[secret_key_canary_*]` — right database, wrong key | 503, alert naming the KEY, not the database | one query |
 * | `refused[*]` — credential, connectivity, anything else | 503, alert, NOT the fingerprint alarm; `Retry-After` when the database is restarting | varies |
 *
 * Every one of them is a refusal to serve. None degrades to a default workspace,
 * because §3's failure mode is precisely that a wrong-but-plausible answer looks
 * correct all the way down.
 */
import { logger } from '@/lib/server/logger'
import {
  DATABASE_UNAVAILABLE_RETRY_AFTER,
  isDatabaseUnavailableCode,
} from '@/lib/server/database-unavailable'
import {
  APP_FLOOR_REFUSAL_CODE,
  SCHEMA_FLOOR_MISCONFIGURED_CODE,
  SCHEMA_FLOOR_REFUSAL_CODE,
} from '@/lib/server/fleet/schema-floor'
import { isActivitySignal, noteWorkspaceActivity } from './activity'
import { unavailableResponse } from './unavailable-page'
import { warnUnknownHost } from './unknown-host-log'
import { isIdentityFailureCode, isKeyCustodyFailureCode } from './fingerprint'
import { acquireScopeForHost } from './resolver'
import { requestWorkspaceHost } from './saas-edge-host'
import { runWithWorkspaceScope } from './workspace-context'
import { PROBER_API_PATHS } from '@/lib/server/domains/status/prober/prober-api-paths'

/**
 * Suspension reasons for a workspace removed for breaking the terms. A visitor
 * may have been sent here by a message that asked them for money or
 * credentials, so the page says the workspace is suspended and warns them,
 * instead of reading as an address with nothing at it. The page is worded as a
 * possibility, never a verdict. The code behind it is never shown.
 */
const POLICY_REASONS: ReadonlySet<string> = new Set(['fraud', 'spam', 'prohibited_content'])

/**
 * Suspension reasons a visitor reads as "gone", not "paused", and that are not
 * policy removals: a workspace in its restore window (`deleted`) and a legal
 * request. A reason this build does not know falls through to "paused", which
 * is the safe reading of an unknown code.
 */
const GONE_REASONS: ReadonlySet<string> = new Set(['deleted', 'legal'])

/**
 * The suspension reason for a short planned outage: the workspace's operator is
 * working on it and it comes back by itself. Nobody paused it, so the visitor is
 * told to come back in a few minutes, with a retry hint to match.
 */
const MAINTENANCE_REASON = 'maintenance'

/** Cache-Control on every refusal: a routing decision must never be cached. */
const NO_STORE = { 'cache-control': 'no-store' } as const

function refusal(status: number, body: string, extra?: Record<string, string>): Response {
  return new Response(body, {
    status,
    headers: { 'content-type': 'text/plain; charset=utf-8', ...NO_STORE, ...extra },
  })
}

/**
 * Resolve the workspace for `request` and run `next` inside its scope, or return
 * the refusal. Framework-free so it can be unit tested against a plain Request.
 */
/**
 * Paths that belong to the fleet, not to a workspace.
 *
 * The platform hits these every couple of seconds, and on a wildcard domain
 * they arrive on a workspace hostname like everything else. Resolving a workspace for
 * them would open a pool — and therefore **wake a suspended workspace
 * database** — once per probe, forever, which silently destroys the idle-cost
 * model the pooling exists for. Liveness is process-up only. Readiness under
 * pooled tenancy asserts only that the process can reach the control store, so
 * it needs no workspace either.
 */
const FLEET_PATHS = [
  '/api/health',
  '/api/health/live',
  '/api/health/ready',
  // Answers from the fleet directory alone (`routes/api/health.host.ts`).
  '/api/health/host',
  '/api/internal/job-wake',
  // A prober in another place calls these for every workspace it checks
  // (`domains/status/prober/prober-api.ts`); each request opens the scope of
  // the workspace it names, never the host's.
  ...PROBER_API_PATHS,
]

/**
 * A delivery from an external tracker.
 *
 * Its address is registered with the provider, so it outlives a change of
 * hostname, and no provider re-sends a POST to a redirect's target. The handler
 * authenticates it as it would on the current hostname.
 */
const INTEGRATION_WEBHOOK_PATH = /^\/api\/integrations\/[^/]+\/webhook$/

export { requestWorkspaceHost } from './saas-edge-host'

export async function resolveWorkspaceAndContinue<T>({
  request,
  next,
  log = logger,
}: {
  request: Request
  next: () => Promise<T>
  log?: Pick<typeof logger, 'warn' | 'error' | 'info'>
}): Promise<T | Response> {
  const pathname = new URL(request.url).pathname.replace(/\/$/, '') || '/'
  if (FLEET_PATHS.includes(pathname)) return next()

  const host = requestWorkspaceHost(request)
  let acquisition = await acquireScopeForHost(host, 'request')
  if (
    acquisition.kind === 'redirect' &&
    request.method === 'POST' &&
    INTEGRATION_WEBHOOK_PATH.test(pathname)
  ) {
    // One hop only: a destination that redirects in turn is refused below. So is
    // one that is another workspace: a hostname can be released and claimed
    // again, and some providers' signatures do not name the workspace.
    const destination = await acquireScopeForHost(new URL(acquisition.location).host, 'request')
    // Nor does the request become a destination this process cannot serve or
    // cannot look up: one on another fleet, or any while the registry is
    // unreachable. Their answer is "try again", which a provider would do
    // against this obsolete address; the 409 below says the address changed.
    const elsewhere =
      destination.kind === 'other_fleet' || destination.kind === 'registry_unavailable'
    const destinationKey =
      destination.kind === 'ok'
        ? destination.scope.workspace.workspaceKey
        : !elsewhere && 'workspaceKey' in destination
          ? destination.workspaceKey
          : null
    if (destinationKey === acquisition.workspaceKey) acquisition = destination
  }

  switch (acquisition.kind) {
    case 'ok':
      // A served request from someone using the workspace is what keeps it out
      // of dormancy (`activity.ts`); anonymous reads are crawler noise and do
      // not count. Not awaited: the stamp is a throttled control-plane write
      // the request must neither wait on nor fail because of.
      if (isActivitySignal(request)) {
        void noteWorkspaceActivity(acquisition.scope.workspace.workspaceKey)
      }
      return runWithWorkspaceScope(acquisition.scope, next)

    case 'unknown_host':
      warnUnknownHost(acquisition.hostname, log)
      return unavailableResponse(request, 'unknown', { status: 404, host: acquisition.hostname })

    case 'other_fleet':
      // The workspace exists, on another fleet. Whatever routed the request here
      // is behind and will catch up, so this says "try again", never "gone".
      // Nothing about the other fleet is shown, and nothing here is served.
      log.warn(
        { workspaceKey: acquisition.workspaceKey, host: acquisition.hostname },
        'host belongs to a workspace on another fleet; refusing with 503'
      )
      return refusal(503, 'This workspace is temporarily unavailable.', { 'retry-after': '60' })

    case 'registry_unavailable':
      // Not in this fleet's directory, and the registry cannot be asked: the host
      // may be new, gone or on another fleet. A 404 would claim to know.
      log.warn(
        { host: acquisition.hostname ?? host },
        'host is not in the fleet directory and the control database is unreachable; refusing with 503'
      )
      return refusal(503, 'This workspace is temporarily unavailable.', { 'retry-after': '60' })

    case 'redirect': {
      if (request.method !== 'GET' && request.method !== 'HEAD') {
        log.warn(
          {
            workspaceKey: acquisition.workspaceKey,
            host: acquisition.hostname,
            method: request.method,
          },
          'unsafe request refused on obsolete workspace hostname'
        )
        return refusal(409, 'This workspace URL has changed. Reload from its current address.')
      }
      const target = new URL(request.url)
      const canonical = new URL(acquisition.location)
      target.protocol = canonical.protocol
      target.hostname = canonical.hostname
      target.port = ''
      log.info(
        {
          workspaceKey: acquisition.workspaceKey,
          from: acquisition.hostname,
          to: canonical.hostname,
        },
        'redirecting obsolete workspace hostname'
      )
      return new Response(null, {
        status: 308,
        headers: { location: target.toString(), ...NO_STORE },
      })
    }

    case 'suspended':
      log.warn(
        { workspaceKey: acquisition.workspaceKey, reason: acquisition.reason },
        'workspace is suspended'
      )
      // The reason goes to the log, never to the visitor: they are the
      // workspace's customers, and a billing or moderation reason is not theirs
      // to read. A deleted workspace is gone as far as they can tell; a policy
      // removal is suspended, a legal one blank; maintenance ends by itself; any other suspension is a
      // pause the team can lift.
      if (acquisition.reason === 'deleted') {
        return unavailableResponse(request, 'deleted', { status: 404, host: acquisition.hostname })
      }
      // A policy removal is not "deleted by the team that ran it" and its owner
      // cannot restore it, so it gets its own page, with a warning.
      if (POLICY_REASONS.has(acquisition.reason)) {
        return unavailableResponse(request, 'suspended', {
          status: 404,
          host: acquisition.hostname,
        })
      }
      // A legal removal reads as an address with nothing at it.
      if (GONE_REASONS.has(acquisition.reason)) {
        return unavailableResponse(request, 'unknown', { status: 404, host: acquisition.hostname })
      }
      if (acquisition.reason === MAINTENANCE_REASON) {
        return unavailableResponse(request, 'maintenance', {
          status: 503,
          host: acquisition.hostname,
          headers: { 'retry-after': '60' },
        })
      }
      return unavailableResponse(request, 'paused', {
        status: 503,
        host: acquisition.hostname,
        headers: { 'retry-after': '3600' },
      })

    case 'deleting':
      log.warn({ workspaceKey: acquisition.workspaceKey }, 'workspace is being deleted')
      return unavailableResponse(request, 'deleted', { status: 410, host: acquisition.hostname })

    case 'invalid':
      // Should essentially never fire: the control plane's write path refuses
      // to commit a record its own reader would reject. If it does, something
      // edited the control database by hand or the reader is older than the
      // writer. Never serve it, and never degrade to a default.
      log.error(
        { workspaceKey: acquisition.workspaceKey, host, problems: acquisition.problems },
        'workspace registry record is invalid — refusing to serve'
      )
      return refusal(503, 'This workspace is temporarily unavailable.')

    case 'refused': {
      // EVERY exception from pool checkout arrives here with a `code`, and they
      // do not mean the same thing. This branch used to end in the fingerprint
      // message as its fallthrough, so a missing credential, an unreachable
      // compute or a typo'd MIN_SCHEMA_VERSION all reported as a wrong-database
      // near-miss — §3's cross-workspace alarm, the one an operator reads as a
      // tenancy breach. Measured: `MIN_SCHEMA_VERSION=9999` 503'd every workspace,
      // healthy ones included, under that message.
      //
      // So the fingerprint message is now emitted only for codes that ARE
      // identity failures, and the list is compiler-checked against the union
      // in both directions. There is no fallthrough into it.
      const { workspaceKey, code, detail } = acquisition
      if (code === SCHEMA_FLOOR_REFUSAL_CODE) {
        log.warn(
          { workspaceKey, code, detail },
          'workspace schema is below MIN_SCHEMA_VERSION — this workspace is updating'
        )
        return refusal(
          503,
          'This workspace is being updated. It will be available again shortly.',
          // A rollout is measured in minutes per workspace; a client that retries
          // sooner than this is adding load to a database that is migrating.
          { 'retry-after': '30' }
        )
      }
      if (code === APP_FLOOR_REFUSAL_CODE) {
        // The right database, and a healthy one: a newer build has removed
        // schema this build still reads. Waiting does not fix this replica, a
        // roll forward does, and a retry is likely to land on a newer one.
        // Error, not warn: an upgrade removes schema only once it believes no
        // older build is serving, so this firing means that belief was wrong.
        log.error(
          { workspaceKey, code, detail },
          'this build is older than this workspace database allows; roll this replica forward'
        )
        return refusal(
          503,
          'This workspace is being updated. It will be available again shortly.',
          { 'retry-after': '30' }
        )
      }
      if (code === SCHEMA_FLOOR_MISCONFIGURED_CODE) {
        // Not the workspace's fault and not survivable by waiting: this process
        // cannot resolve its own serving floor, so it is refusing every workspace.
        // Startup validation should have caught it; if this fires, it did not.
        log.error(
          { workspaceKey, code, detail },
          'MIN_SCHEMA_VERSION does not name a bundled migration — this process is misconfigured ' +
            'and is refusing every workspace'
        )
        return refusal(503, 'This workspace is temporarily unavailable.')
      }
      if (isIdentityFailureCode(code)) {
        log.error(
          { workspaceKey, code, detail },
          'workspace database refused the fingerprint — refusing to serve'
        )
        return refusal(503, 'This workspace is temporarily unavailable.')
      }
      if (isKeyCustodyFailureCode(code)) {
        // Deliberately NOT the fingerprint alarm. The database can be exactly
        // the right one while the key is wrong, and an operator reading a
        // tenancy-breach alarm would go looking at the registry when the repair
        // is a custody script. `detail` carries that script and the reason
        // provisioning will not run it.
        log.error(
          { workspaceKey, code, detail },
          'the workspace key and the workspace database do not belong to each other — refusing to serve'
        )
        return refusal(503, 'This workspace is temporarily unavailable.')
      }
      // Everything else: the connection could not be opened or verified for a
      // reason that says nothing about which database it is. Loud, but not the
      // cross-workspace alarm.
      log.error(
        { workspaceKey, code, detail },
        'could not open a verified connection for this workspace — refusing to serve'
      )
      // A database that is restarting is back in seconds; say when to return.
      return refusal(
        503,
        'This workspace is temporarily unavailable.',
        isDatabaseUnavailableCode(code)
          ? { 'retry-after': String(DATABASE_UNAVAILABLE_RETRY_AFTER) }
          : undefined
      )
    }
  }
}
