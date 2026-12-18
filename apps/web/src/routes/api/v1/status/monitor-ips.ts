import { createFileRoute } from '@tanstack/react-router'
import { successResponse } from '@/lib/server/domains/api/responses'
import { monitorEgressIps } from '@/lib/server/domains/status/monitor/probe-config'

export const Route = createFileRoute('/api/v1/status/monitor-ips')({
  server: {
    handlers: {
      /**
       * GET /api/v1/status/monitor-ips
       * The addresses uptime checks leave from (`QUACKBACK_MONITOR_EGRESS_IPS`),
       * so a target can allow them through its firewall. Public: no API key,
       * no workspace data, the same answer for every caller.
       */
      GET: async () => {
        const response = successResponse({ ips: monitorEgressIps() })
        response.headers.set('Cache-Control', 'public, max-age=3600')
        return response
      },
    },
  },
})
