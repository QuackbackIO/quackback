/**
 * How a typed server error crosses to the browser (registered in start.ts).
 *
 * The framework serializes any thrown `Error` as its message alone. A typed
 * error below 500 is a planned refusal (not found, forbidden, a conflict), so
 * it also carries its `code` and `statusCode`: the client acts on the code,
 * never on the message. A rate-limit refusal also carries its `retryAfter`
 * seconds, so the client can say how long to wait, and a refusal may carry
 * `values` (strings and numbers, such as a count) for the page to word it
 * with. Nothing else on it crosses (no cause, no stack, no other fields).
 *
 * A failure on our side that was written for people (`safeToShow`, such as
 * `ServiceUnavailableError`) crosses the same way, so the page can word it
 * from its code and values in the reader's language. Any other typed error of
 * 500 or above and a plain throw keep the framework's message-only shape; in
 * production the server-function logging middleware has already replaced a
 * technical one with a plain sentence.
 *
 * In the browser the error arrives as a plain `Error` with those fields as its
 * own properties and its class name as `name`; `instanceof` a domain class
 * does not hold there, so readers check `code` or `statusCode`.
 */
import { createSerializationAdapter } from '@tanstack/react-router'
import { DomainException, isSafeToShow } from './errors'

interface TypedErrorWire {
  name: string
  code: string
  statusCode: number
  message: string
  retryAfter?: number
  values?: RefusalValues
}

/** Strings and numbers a refusal names, for the page's own wording of it. */
export type RefusalValues = Record<string, string | number>

/**
 * A typed error the browser may see in full: a planned refusal below 500, or a
 * failure on our side whose message was written for people.
 */
function isPlannedTypedError(value: unknown): value is DomainException {
  return value instanceof DomainException && (value.statusCode < 500 || isSafeToShow(value))
}

/** The seconds a refusal asks the caller to wait, when it says so. */
function retryAfterOf(error: DomainException): number | undefined {
  const value = (error as { retryAfter?: unknown }).retryAfter
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

/** The values a refusal names, keeping only strings and finite numbers. */
function valuesOf(error: DomainException): RefusalValues | undefined {
  const raw = (error as { values?: unknown }).values
  if (!raw || typeof raw !== 'object') return undefined
  const values: RefusalValues = {}
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value === 'string' || (typeof value === 'number' && Number.isFinite(value))) {
      values[key] = value
    }
  }
  return Object.keys(values).length > 0 ? values : undefined
}

/** The error the browser receives for a planned typed error. */
function reviveTypedError(wire: TypedErrorWire): DomainException {
  const error = new Error(wire.message)
  error.name = wire.name
  return Object.assign(error, {
    code: wire.code,
    statusCode: wire.statusCode,
    ...(wire.retryAfter !== undefined ? { retryAfter: wire.retryAfter } : {}),
    ...(wire.values ? { values: wire.values } : {}),
  }) as unknown as DomainException
}

export const typedErrorSerializationAdapter = createSerializationAdapter({
  key: 'quackback-typed-error',
  test: isPlannedTypedError,
  toSerializable: (error: DomainException): TypedErrorWire => {
    const retryAfter = retryAfterOf(error)
    const values = valuesOf(error)
    return {
      name: error.name,
      code: error.code,
      statusCode: error.statusCode,
      message: error.message,
      ...(retryAfter !== undefined ? { retryAfter } : {}),
      ...(values ? { values } : {}),
    }
  },
  fromSerializable: reviveTypedError,
})
