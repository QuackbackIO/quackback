/**
 * Test-side client for the monitor fake target (stand-ins/monitor-target.ts).
 *
 *   const url = monitorTarget.url(key)               // the monitor's URL
 *   await monitorTarget.script(key, { status: 500 }) // it fails from now on
 *   const seen = await monitorTarget.requests(key)
 *   await monitorTarget.tcp(false)                  // Port monitors: refused
 *   await monitorTarget.dns(name, { records: { A: ['203.0.113.10'] } })
 *
 * Use a key unique to the test; the target is shared by every worker.
 */
import type { DnsStubScript, TargetRequest, TargetScript } from './stand-ins/monitor-target'
import { MONITOR_TARGET_HOSTNAME, supportEnv } from './env'

export type { DnsStubScript, TargetRequest, TargetScript }

async function control(path: string, body: unknown): Promise<void> {
  const res = await fetch(`${supportEnv().monitorTargetControlUrl}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  if (!res.ok) throw new Error(`monitor target ${path} failed: ${res.status}`)
}

/** A key the target accepts, from a test marker. */
export function targetKey(marker: string): string {
  return marker.replace(/[^A-Za-z0-9._-]/g, '-').slice(0, 80)
}

export const monitorTarget = {
  /**
   * The URL a monitor checks for `key`. `host` is a name under the target
   * (`h1`, `days5`), for a test that needs distinct hosts or a certificate
   * with a given number of days left.
   */
  url(key: string, opts: { https?: boolean; host?: string } = {}): string {
    const env = supportEnv()
    const https = opts.https ?? false
    const hostname = opts.host ? `${opts.host}.${MONITOR_TARGET_HOSTNAME}` : MONITOR_TARGET_HOSTNAME
    const port = https ? env.monitorTargetHttpsPort : env.monitorTargetHttpPort
    return `${https ? 'https' : 'http'}://${hostname}:${port}/t/${key}`
  },

  /** Answer every request for `key` as scripted from now on ({} restores 200 "ok"). */
  async script(key: string, script: TargetScript): Promise<void> {
    const res = await fetch(`${supportEnv().monitorTargetControlUrl}/__target/keys/${key}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(script),
    })
    if (!res.ok) throw new Error(`monitor target script failed: ${res.status}`)
  },

  /** A Port monitor's host and port: the target's TCP listener. */
  tcpTarget(): { host: string; port: number } {
    return { host: MONITOR_TARGET_HOSTNAME, port: supportEnv().monitorTargetTcpPort }
  },

  /** Open (or close, so connections are refused) the TCP listener every Port monitor checks. */
  async tcp(accept: boolean): Promise<void> {
    await control('/__target/tcp', { accept })
  },

  /** A name for `key` that only the DNS stub answers, and the DNS server to ask for it. */
  dnsName(key: string): string {
    const label = key
      .toLowerCase()
      .replace(/[^a-z0-9-]/g, '-')
      .slice(0, 60)
      .replace(/^-+|-+$/g, '')
    return `${label}.dns.example.com`
  },
  dnsServer: '127.0.0.1',

  /** Answer `name` as scripted from now on. */
  async dns(name: string, script: DnsStubScript): Promise<void> {
    await control(`/__target/dns/${name}`, script)
  },

  async requests(key: string): Promise<TargetRequest[]> {
    const res = await fetch(
      `${supportEnv().monitorTargetControlUrl}/__target/requests?key=${encodeURIComponent(key)}`
    )
    if (!res.ok) throw new Error(`monitor target requests failed: ${res.status}`)
    return (await res.json()) as TargetRequest[]
  },
}
