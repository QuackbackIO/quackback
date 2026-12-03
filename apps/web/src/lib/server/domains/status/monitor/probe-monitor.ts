/**
 * One probe of any checked type, as the prober, the post guard's fresh
 * check and Test now run it: an HTTP(S) or Keyword request
 * (`probe-client.ts`), a Port connection (`probe-port.ts`) or a DNS lookup
 * (`probe-dns.ts`). Every type returns the same `ProbeResult`, so retries,
 * thresholds, verdicts and rollups do not depend on the type.
 */
import { isIP } from 'node:net'
import { probeHttp, type ProbeDeps, type ProbeRequest, type ProbeResult } from './probe-client'
import { probeDns, type DnsProbeRequest } from './probe-dns'
import { probePort, type PortProbeRequest } from './probe-port'

export type MonitorProbe =
  | { type: 'http'; request: ProbeRequest }
  | { type: 'port'; request: PortProbeRequest }
  | { type: 'dns'; request: DnsProbeRequest }

export function runMonitorProbe(probe: MonitorProbe, deps?: ProbeDeps): Promise<ProbeResult> {
  switch (probe.type) {
    case 'http':
      return probeHttp(probe.request, deps)
    case 'port':
      return probePort(probe.request, deps)
    case 'dns':
      return probeDns(probe.request, deps)
  }
}

/**
 * The host a probe's target is counted under by the breaker's hosts leg: the
 * URL's host, the Port host, or the DNS check's resolver (or the name, with
 * the system resolver). Null when it does not parse.
 */
export function monitorProbeHost(probe: MonitorProbe): string | null {
  switch (probe.type) {
    case 'http':
      try {
        return new URL(probe.request.url).hostname.toLowerCase() || null
      } catch {
        return null
      }
    case 'port':
      return (
        probe.request.host
          .trim()
          .replace(/^\[|\]$/g, '')
          .toLowerCase() || null
      )
    case 'dns': {
      const resolver = probe.request.resolver?.trim()
      if (resolver && isIP(resolver.replace(/^\[|\]$/g, ''))) return resolver.toLowerCase()
      return probe.request.host.trim().toLowerCase().replace(/\.$/, '') || null
    }
  }
}
