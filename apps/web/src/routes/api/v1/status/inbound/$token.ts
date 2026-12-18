import { createFileRoute } from '@tanstack/react-router'
import { logger } from '@/lib/server/logger'

const log = logger.child({ component: 'status-inbound-alert-route' })

/** Read at most `maxBytes` of the body, or null when it is longer. */
async function readCapped(request: Request, maxBytes: number): Promise<Uint8Array | null> {
  if (!request.body) return new Uint8Array()
  const reader = request.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > maxBytes) {
      await reader.cancel().catch(() => undefined)
      return null
    }
    chunks.push(value)
  }
  const out = new Uint8Array(size)
  let at = 0
  for (const chunk of chunks) {
    out.set(chunk, at)
    at += chunk.byteLength
  }
  return out
}

const STATUS = {
  accepted: 200,
  ignored: 202,
  invalid: 400,
  unauthorized: 401,
  unknown: 404,
  too_large: 413,
  throttled: 429,
} as const

/**
 * An inbound alert. The token in the path is the only credential besides an
 * optional signature: no API key, no session. Answers, with a small JSON
 * body:
 * - 200 `{ accepted: true, state: 'down' | 'up', duplicate }`;
 * - 202 `{ accepted: false }` when the state is in neither of the monitor's
 *   lists;
 * - 400 when the body is not JSON, 401 when a required signature is missing
 *   or wrong, 404 for a token that names no Inbound alert monitor,
 *   malformed or not, 413 over 64 KiB, 429 over the token's rate, when
 *   the sender has guessed too many tokens that name no monitor, or when the
 *   token cannot be checked yet, as for one issued a moment ago (send it
 *   again after `Retry-After` seconds).
 */
async function receive(request: Request, token: string): Promise<Response> {
  const headers = { 'Cache-Control': 'no-store', 'Content-Type': 'application/json' }
  try {
    const [{ acceptInboundAlert }, { getClientIp }] = await Promise.all([
      import('@/lib/server/domains/status/status.inbound-alert'),
      import('@/lib/server/domains/api/rate-limit'),
    ])
    const outcome = await acceptInboundAlert({
      token,
      readBody: (maxBytes) => readCapped(request, maxBytes),
      header: (name) => request.headers.get(name),
      clientIp: getClientIp(request),
    })
    const body =
      outcome.kind === 'accepted'
        ? { accepted: true, state: outcome.verdict, duplicate: outcome.duplicate }
        : outcome.kind === 'ignored'
          ? { accepted: false }
          : { error: outcome.kind }
    return new Response(JSON.stringify(body), {
      status: STATUS[outcome.kind],
      headers: outcome.kind === 'throttled' ? { ...headers, 'Retry-After': '5' } : headers,
    })
  } catch (err) {
    log.error({ err }, 'inbound alert failed')
    return new Response(JSON.stringify({ error: 'unavailable' }), { status: 503, headers })
  }
}

export const Route = createFileRoute('/api/v1/status/inbound/$token')({
  server: {
    handlers: {
      /**
       * POST /api/v1/status/inbound/:token
       * Record an alert for the Inbound alert monitor the token belongs to.
       */
      POST: async ({ request, params }) => receive(request, params.token),
    },
  },
})
