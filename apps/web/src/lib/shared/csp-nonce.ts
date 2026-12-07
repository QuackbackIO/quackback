/**
 * The per-request nonce a server-rendered document's inline scripts carry.
 *
 * The security headers middleware puts an empty holder in the request context
 * (see middleware/security-headers.ts). The router reads its nonce through
 * `documentCspNonce`, and the first read mints the value. A request whose
 * document never asks for a nonce (a server route, a server function, a file)
 * leaves the holder empty, so only a document that carries the nonce is sent
 * with a policy naming it.
 *
 * The browser needs no value from here: the framework reads the nonce back
 * from the document's `csp-nonce` meta tag when it hydrates.
 *
 * No server-only imports: the router reaches this module on both sides.
 */
import { createIsomorphicFn, getGlobalStartContext } from '@tanstack/react-start'

export interface CspNonceHolder {
  nonce?: string
}

/** The request context key the holder travels under. */
export const CSP_NONCE_CONTEXT_KEY = 'cspNonce'

/** The meta tag the framework reads the nonce from in the browser. */
export const CSP_NONCE_META_PROPERTY = 'csp-nonce'

/** 128 random bits, base64. */
export function mintCspNonce(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  return btoa(String.fromCharCode(...bytes))
}

/** The holder's nonce, minted on first use. */
export function claimCspNonce(holder: CspNonceHolder): string {
  return (holder.nonce ??= mintCspNonce())
}

/** The current request's document nonce, or undefined outside a request. */
export const documentCspNonce = createIsomorphicFn()
  .server((): string | undefined => {
    try {
      const context = getGlobalStartContext() as { cspNonce?: CspNonceHolder } | undefined
      return context?.cspNonce ? claimCspNonce(context.cspNonce) : undefined
    } catch {
      // Outside a request (or before the request middleware ran).
      return undefined
    }
  })
  .client((): string | undefined => undefined)
