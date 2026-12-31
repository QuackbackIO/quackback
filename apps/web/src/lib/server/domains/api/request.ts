/**
 * Reading what a REST caller sent: the JSON body and the paging parameters.
 * Input the caller got wrong throws a ValidationError, which every route's
 * handleDomainError answers with a 400, never a 500.
 */
import { ensureTypeId, isValidTypeId, type IdPrefix } from '@quackback/ids'
import { ValidationError } from '@/lib/shared/errors'

export function readIdempotencyKey(request: Request): string | undefined {
  const key = request.headers.get('Idempotency-Key')
  if (key === null) return undefined
  if (!/^[A-Za-z0-9._:-]{1,128}$/.test(key)) {
    throw new ValidationError(
      'VALIDATION_ERROR',
      'Idempotency-Key must contain 1 to 128 characters from A-Z, a-z, 0-9, . _ : -'
    )
  }
  return key
}

/**
 * The request body parsed as JSON, or undefined when there is no body (the
 * route's schema then says what was missing).
 */
export async function readJsonBody(request: Request): Promise<unknown> {
  const text = await request.text()
  if (!text.trim()) return undefined
  try {
    return JSON.parse(text)
  } catch {
    throw new ValidationError('VALIDATION_ERROR', 'Request body must be valid JSON')
  }
}

/**
 * `?cursor=` (or another id parameter, such as `?before=`): the id of the last
 * row on the previous page. Anything that is not a TypeID is a 400; a TypeID
 * that names no row pages from the start.
 */
export function parseCursor(url: URL, name = 'cursor'): string | undefined {
  const cursor = url.searchParams.get(name)
  if (!cursor) return undefined
  if (!isValidTypeId(cursor)) {
    throw new ValidationError('VALIDATION_ERROR', `Invalid ${name} format`)
  }
  return cursor
}

/**
 * These keyset pages have no implicit restart. A caller appending pages
 * needs the same reset signal for a malformed ID and an unavailable anchor.
 */
export function parseKeysetCursor<P extends IdPrefix>(value: string | null | undefined, prefix: P) {
  if (value == null) return undefined
  if (!isValidTypeId(value, prefix))
    throw new ValidationError('INVALID_CURSOR', 'Invalid cursor. Restart the list.')
  return ensureTypeId(value, prefix)
}

export function parseStrictCursor(url: URL): boolean {
  const raw = url.searchParams.get('strictCursor')
  if (raw !== null && raw !== 'true' && raw !== 'false') {
    throw new ValidationError('VALIDATION_ERROR', 'strictCursor must be true or false')
  }
  return raw === 'true'
}

/** Existing REST consumers recover by restarting. Appending clients can
 * explicitly opt into a 400 if the original page can no longer be resumed. */
export function parseListCursor<T extends string = string>(
  url: URL,
  prefix: IdPrefix,
  name = 'cursor'
) {
  const strictCursor = parseStrictCursor(url)
  const value = parseCursor(url, name)
  if (!value) return { cursor: undefined, strictCursor }
  if (!isValidTypeId(value, prefix)) {
    if (strictCursor) throw new ValidationError('INVALID_CURSOR', 'Invalid cursor format')
    return { cursor: undefined, strictCursor }
  }
  return { cursor: ensureTypeId(value, prefix) as T, strictCursor }
}

/** A query parameter that must be a whole number of at least `min`, or absent. */
function wholeNumberParam(url: URL, name: string, min: number): number | undefined {
  const raw = url.searchParams.get(name)
  if (raw === null || raw === '') return undefined
  if (!/^\d+$/.test(raw) || Number(raw) < min) {
    throw new ValidationError(
      'VALIDATION_ERROR',
      `${name} must be a whole number of ${min} or more`
    )
  }
  return Number(raw)
}

/** `?limit=`: a whole number from 1, `fallback` when absent, capped at `max`. */
export function parseLimit(url: URL, { fallback = 20, max = 100 } = {}): number {
  return Math.min(wholeNumberParam(url, 'limit', 1) ?? fallback, max)
}

/** `?offset=`: a whole number from 0, 0 when absent. */
export function parseOffset(url: URL): number {
  return wholeNumberParam(url, 'offset', 0) ?? 0
}
