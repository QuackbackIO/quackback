/**
 * The nonce a rendered document's scripts carry, kept against its response
 * until the server entry sets the document's headers.
 *
 * Keyed by the body stream, the identity that survives from request
 * middleware to the entry (see response-hooks.ts).
 *
 * No server-only imports: request middleware reaches this module from the
 * isomorphic start config.
 */

const documentNonces = new WeakMap<ReadableStream<Uint8Array>, string>()

/** Record that `response` is a document whose scripts carry `nonce`. */
export function noteDocumentNonce(response: Response, nonce: string): void {
  if (response.body) documentNonces.set(response.body, nonce)
}

/** The nonce recorded for `response`, removed as it is taken. */
export function takeDocumentNonce(response: Response): string | undefined {
  if (!response.body) return undefined
  const nonce = documentNonces.get(response.body)
  documentNonces.delete(response.body)
  return nonce
}
