/**
 * Opens the request's document nonce and hands it to the server entry.
 *
 * The router mints the nonce only when it renders a document (see
 * lib/shared/csp-nonce.ts). When it did, the nonce is recorded against the
 * response so the entry can name it in the document's content policy
 * (lib/server/security-headers.ts). The headers themselves are set at the
 * entry, where every route's own headers are already on the response.
 *
 * The response is handed back untouched.
 */
import { createMiddleware } from '@tanstack/react-start'
import { CSP_NONCE_CONTEXT_KEY, type CspNonceHolder } from '@/lib/shared/csp-nonce'
import { noteDocumentNonce } from '@/lib/server/document-nonce'

export const securityHeadersMiddleware = createMiddleware().server(async ({ next }) => {
  const holder: CspNonceHolder = {}
  const result = await next({ context: { [CSP_NONCE_CONTEXT_KEY]: holder } })
  if (holder.nonce && result.response) noteDocumentNonce(result.response, holder.nonce)
  return result
})
