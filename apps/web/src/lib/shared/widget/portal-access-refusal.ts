/**
 * A private portal's refusal of a widget feedback write (a post, a vote, a
 * comment or a reaction), returned by the server function as a value so the
 * widget can say so instead of failing on a result it cannot read.
 */
export interface PortalAccessRefusal {
  ok: false
  code: 'PORTAL_ACCESS_REQUIRED'
  /** The server's English sentence, for logs. */
  message: string
}

export const PORTAL_ACCESS_REFUSAL: PortalAccessRefusal = {
  ok: false,
  code: 'PORTAL_ACCESS_REQUIRED',
  message: 'Portal access required',
}

export function isPortalAccessRefusal(value: unknown): value is PortalAccessRefusal {
  if (!value || typeof value !== 'object') return false
  const v = value as { ok?: unknown; code?: unknown }
  return v.ok === false && v.code === 'PORTAL_ACCESS_REQUIRED'
}

/**
 * The refusal as a thrown error, for a mutation: its rollback and `onError`
 * run as for any other failure, and the caller can read `code`.
 */
export class PortalAccessRefusalError extends Error {
  readonly code = 'PORTAL_ACCESS_REQUIRED' as const
  constructor(refusal: PortalAccessRefusal) {
    super(refusal.message)
    this.name = 'PortalAccessRefusalError'
  }
}

/** The result, or the refusal thrown as a `PortalAccessRefusalError`. */
export function throwIfPortalAccessRefusal<T>(result: T | PortalAccessRefusal): T {
  if (isPortalAccessRefusal(result)) throw new PortalAccessRefusalError(result)
  return result
}
