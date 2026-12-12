/**
 * Which fleet this process belongs to, read without loading the app config.
 *
 * A pooled deployment can be split into several fleets, each a separate set of
 * processes serving the workspaces whose registry row names it
 * (`cp_workspace_registry.pg_cluster_id`). The id is opaque: the app compares
 * it with that column and never reads meaning into either value.
 *
 * Everything here is pooled-only. A single-workspace install that carries one of
 * these variables behaves exactly as if it did not, and an unset
 * `QUACKBACK_FLEET_ID` keeps a pooled process on the registry-per-lookup path it
 * has always used. See TENANCY.md, "Fleets".
 *
 * Read from the environment, like `mode.ts`, so the logger and the readiness
 * probe can ask without validating every other variable on the way.
 */
import { isPooledTenancy } from './mode'

type Env = Record<string, string | undefined>

function trimmed(value: string | undefined): string | null {
  const v = value?.trim()
  return v ? v : null
}

/** This process's fleet id, or null when it has none (or is not pooled). */
export function fleetId(env: Env = process.env): string | null {
  if (!isPooledTenancy(env)) return null
  return trimmed(env.QUACKBACK_FLEET_ID)
}

/**
 * The `fleet` field stamped on every log line: the display label when one is
 * set, the fleet id otherwise. Display only; nothing branches on it.
 */
export function fleetLogLabel(env: Env = process.env): string | null {
  if (!isPooledTenancy(env)) return null
  return trimmed(env.QUACKBACK_FLEET_LABEL) ?? fleetId(env)
}

/**
 * A new fleet with no workspaces yet: its directory is legitimately empty, and
 * readiness must not wait for a first workspace that only arrives once the
 * fleet is serving.
 */
export function fleetBootstrap(env: Env = process.env): boolean {
  return fleetId(env) !== null && env.QUACKBACK_FLEET_BOOTSTRAP?.trim() === '1'
}

/**
 * The database hosts this fleet may open, or null when no list is configured.
 * Hostnames only, compared case-insensitively; a port is not part of the match.
 * An IPv6 address is matched as a URL spells it, in brackets: `[2001:db8::1]`.
 */
export function fleetDatabaseHosts(env: Env = process.env): ReadonlySet<string> | null {
  if (fleetId(env) === null) return null
  const raw = trimmed(env.QUACKBACK_FLEET_PG_HOSTS)
  if (raw === null) return null
  const hosts = raw
    .split(',')
    .map((h) => h.trim().toLowerCase())
    .filter((h) => h !== '')
  return hosts.length > 0 ? new Set(hosts) : null
}

function dsnHost(dsn: string): string | null {
  try {
    const host = new URL(dsn).hostname.toLowerCase()
    return host === '' ? null : host
  } catch {
    return null
  }
}

/**
 * Why this workspace's database must not be opened by this fleet, or null when
 * it may be.
 *
 * Both endpoints are checked: a record whose pooled URL is local but whose
 * direct URL points elsewhere would still let a migration or a LISTEN reach
 * across. A DSN with no readable host is refused rather than waved through.
 */
export function fleetDatabaseHostRefusal(
  database: { pooledUrl: string; directUrl: string },
  env: Env = process.env
): string | null {
  const allowed = fleetDatabaseHosts(env)
  if (allowed === null) return null
  for (const dsn of [database.pooledUrl, database.directUrl]) {
    const host = dsnHost(dsn)
    if (host === null) return 'a workspace database URL has no readable host'
    if (!allowed.has(host)) {
      return `database host ${host} is not in QUACKBACK_FLEET_PG_HOSTS for this fleet`
    }
  }
  return null
}
