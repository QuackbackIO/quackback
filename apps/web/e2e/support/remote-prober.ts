/**
 * A second check location for the monitor journeys: the same production
 * build started as a prober in another place (`QUACKBACK_ROLE=prober` with
 * `QUACKBACK_PROBER_API_URL`), with no database at all. It talks to the test
 * server only through the prober HTTP interface, with its own source row and
 * key, and checks the monitor fake target like the server's own prober.
 *
 *   const remote = await startRemoteProber()   // adds and enables the source
 *   ...                                       // every monitor is now 2 of 2
 *   await remote.stop()                        // stops it and disables the source
 *
 * While it runs every checked monitor in the workspace is checked from two
 * locations, so only serial specs start it.
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { closeSync, mkdirSync, openSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import postgres from 'postgres'
import { pollFor, supportDb } from './db'
import { SUPPORT_RUN_DIR, supportEnv } from './env'

export const REMOTE_SOURCE = 'e2e-remote'
export const REMOTE_LABEL = 'Second location'

const appDir = resolve(dirname(fileURLToPath(import.meta.url)), '../..')

export interface RemoteProber {
  sourceId: string
  label: string
  logPath: string
  stop(): Promise<void>
}

/**
 * A pooled server with a fleet id keeps this source's breaker per fleet in the
 * registry database, not on the source row: close that one too. Without a
 * fleet id (or pooled tenancy) there is none.
 */
async function resetFleetBreaker(app: Record<string, string>): Promise<void> {
  const fleet = app.QUACKBACK_FLEET_ID?.trim()
  const controlUrl = app.QUACKBACK_CONTROL_DATABASE_URL
  if (app.QUACKBACK_TENANCY !== 'pooled' || !fleet || !controlUrl) return
  const control = postgres(controlUrl, { max: 1, onnotice: () => {} })
  try {
    await control`
      DELETE FROM cp_monitor_fleet_breakers
      WHERE source_id = ${REMOTE_SOURCE} AND fleet_id = ${fleet}`
  } finally {
    await control.end({ timeout: 5 })
  }
}

export async function startRemoteProber(): Promise<RemoteProber> {
  const env = supportEnv()
  const port = Number(env.app.E2E_REMOTE_PROBER_PORT)
  const key = randomBytes(32).toString('hex')
  const keyHash = createHash('sha256').update(key).digest('hex')
  await supportDb()`
    INSERT INTO status_monitor_sources (id, kind, label, key_hash, enabled)
    VALUES (${REMOTE_SOURCE}, 'probe', ${REMOTE_LABEL}, ${keyHash}, true)
    ON CONFLICT (id) DO UPDATE
      SET enabled = true, label = excluded.label, key_hash = excluded.key_hash,
          breaker_open_until = NULL`
  await resetFleetBreaker(env.app)

  // Everything the server gets (the harness gate, the fake target, the short
  // clocks, the stand-ins' CA) but its database and its secret key.
  const { DATABASE_URL: _db, SECRET_KEY: _secret, ...shared } = env.app
  const childEnv: Record<string, string> = {
    PATH: process.env.PATH ?? '',
    HOME: process.env.HOME ?? '',
    ...shared,
    PORT: String(port),
    QUACKBACK_ROLE: 'prober',
    QUACKBACK_PROBER_SOURCE: REMOTE_SOURCE,
    QUACKBACK_PROBER_API_URL: env.baseUrl,
    QUACKBACK_PROBER_KEY: key,
    SECRET_KEY: randomBytes(24).toString('hex'),
    OTEL_SERVICE_NAME: 'quackback-remote-prober',
  }

  mkdirSync(SUPPORT_RUN_DIR, { recursive: true })
  const logPath = resolve(SUPPORT_RUN_DIR, 'remote-prober.log')
  const logFd = openSync(logPath, 'a')
  const child: ChildProcess = spawn('bun', [resolve(appDir, '.output/server/index.mjs')], {
    cwd: appDir,
    env: childEnv,
    stdio: ['ignore', logFd, logFd],
  })
  const exited = new Promise<void>((done) => child.once('exit', () => done()))

  async function stop(): Promise<void> {
    if (child.exitCode === null) {
      child.kill('SIGTERM')
      await Promise.race([exited, new Promise((r) => setTimeout(r, 15_000))])
      if (child.exitCode === null) child.kill('SIGKILL')
    }
    closeSync(logFd)
    // Disabled again, so later specs check from one location.
    await supportDb()`
      UPDATE status_monitor_sources SET enabled = false WHERE id = ${REMOTE_SOURCE}`
  }

  // The server entry starts the prober on its first request.
  try {
    await pollFor(
      'the remote prober to answer',
      async () => {
        try {
          const res = await fetch(`http://127.0.0.1:${port}/api/health/live`)
          return res.ok ? true : null
        } catch {
          return null
        }
      },
      { timeoutMs: 60_000 }
    )
  } catch (err) {
    await stop()
    throw new Error(`${String(err)}; see ${logPath}`)
  }

  return { sourceId: REMOTE_SOURCE, label: REMOTE_LABEL, logPath, stop }
}
