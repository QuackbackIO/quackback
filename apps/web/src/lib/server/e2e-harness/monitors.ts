/**
 * The uptime monitor seams the e2e suites use, all behind the harness gate
 * (`./gate.ts`). A real deployment finds every one of them closed.
 *
 * - **The fake target** (`isE2eMonitorTarget`): probes may reach the suite's
 *   fake target on loopback, which the probe address policy otherwise never
 *   allows. `E2E_MONITOR_TARGETS` lists it as `host:port` entries; a URL
 *   matches when its port is one listed for that host and its hostname is
 *   that host or a name under it (`h1.monitor-target.localhost`), so a test
 *   can put monitors on many distinct hosts. Each configured hostname must be
 *   a loopback name (`*.localhost`), never an address, and the probe then
 *   connects only to loopback addresses for it.
 * - **Short clocks** (`e2eMonitorClock`): the check interval floor
 *   (`E2E_MONITOR_INTERVAL_FLOOR_SECONDS`), how often the prober re-reads
 *   monitors (`E2E_PROBER_RELOAD_MS`) and how often it flushes check counts
 *   (`E2E_MONITOR_FLUSH_SECONDS`), so a journey runs in seconds rather than
 *   minutes. A value is used only while the gate is open, and only when it
 *   is a positive whole number.
 */
import { isE2eHarnessEnabled, isLoopbackHostname } from './gate'

type EnvLike = Record<string, string | undefined>

const TARGETS_ENV = 'E2E_MONITOR_TARGETS'

/** Is this URL the e2e fake target? Always false while the gate is closed. */
export function isE2eMonitorTarget(url: URL, env: EnvLike = process.env): boolean {
  if (!isE2eHarnessEnabled(env)) return false
  const raw = env[TARGETS_ENV]?.trim().toLowerCase()
  if (!raw) return false
  const hostname = url.hostname.toLowerCase()
  const port = url.port || (url.protocol === 'https:' ? '443' : '80')
  for (const entry of raw.split(',')) {
    const match = /^([a-z0-9.-]+):(\d{1,5})$/.exec(entry.trim())
    if (!match) continue
    const [, host, entryPort] = match
    if (!isLoopbackHostname(host) || /^[\d.]+$/.test(host)) continue
    if (entryPort !== port) continue
    if (hostname === host || hostname.endsWith(`.${host}`)) return true
  }
  return false
}

const CLOCKS = {
  intervalFloorSeconds: 'E2E_MONITOR_INTERVAL_FLOOR_SECONDS',
  proberReloadMs: 'E2E_PROBER_RELOAD_MS',
  flushSeconds: 'E2E_MONITOR_FLUSH_SECONDS',
} as const

export type E2eMonitorClock = keyof typeof CLOCKS

/** The e2e value of a monitor clock, or null: gate closed, unset or not a positive whole number. */
export function e2eMonitorClock(name: E2eMonitorClock, env: EnvLike = process.env): number | null {
  if (!isE2eHarnessEnabled(env)) return null
  const raw = env[CLOCKS[name]]?.trim()
  if (!raw || !/^\d+$/.test(raw)) return null
  const value = Number(raw)
  return value > 0 ? value : null
}
