/**
 * The last step before a response leaves the process, applied by the server
 * entry to the framework's final response: give it the default security
 * headers it does not already carry, run any body-end hook registered for
 * it, then compress it when the client accepts compression.
 *
 * This happens here rather than in request middleware because the SSR
 * handler disposes a streamed document whose response a middleware replaced
 * (see `response-hooks.ts`); at the entry the framework has already let go.
 */
import { maybeCompress } from '@/lib/server/middleware/compression'
import { takeResponseBodyEndHook } from '@/lib/server/response-hooks'
import { withDefaultHeaders, withSecurityHeaders } from '@/lib/server/security-headers'

export async function finishResponse(request: Request, framework: Response): Promise<Response> {
  // Every route's own headers are on the response by now.
  let response = withSecurityHeaders(request, framework)
  // Bun 1.4 closes the socket silently. Tell pooling clients before they reuse it.
  if (
    /(?:^|,)\s*close\s*(?:,|$)/i.test(request.headers.get('connection') ?? '') &&
    !request.headers.has('upgrade') &&
    response.status !== 101 &&
    !/^text\/event-stream\s*(?:;|$)/i.test(response.headers.get('content-type') ?? '')
  ) {
    response = withDefaultHeaders(response, { Connection: 'close' })
  }
  const hook = takeResponseBodyEndHook(response)
  const observed = hook ? withBodyEnd(response, hook) : response
  // Kill switch: QUACKBACK_COMPRESSION=off hands responses back unencoded,
  // e.g. behind a proxy that compresses, or to rule compression out.
  if (process.env.QUACKBACK_COMPRESSION === 'off') return observed
  return maybeCompress(observed, request.headers.get('accept-encoding') ?? '')
}

/**
 * `response` with `done` called once its body has been read to the end. The
 * source is read only when the server pulls for more, as it would read the
 * original body.
 */
function withBodyEnd(response: Response, done: () => void): Response {
  const reader = response.body!.getReader()
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      const { done: ended, value } = await reader.read()
      if (ended) {
        controller.close()
        done()
        return
      }
      controller.enqueue(value)
    },
    cancel(reason) {
      return reader.cancel(reason)
    },
  })
  return new Response(body, response)
}
