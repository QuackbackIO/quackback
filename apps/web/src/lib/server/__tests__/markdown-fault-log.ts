/**
 * The log, as a test of markdown reads it.
 *
 * Markdown is kept as plain text when anything at all is thrown out of a
 * parse, and what is no limit is logged as a fault. So a test that expects
 * plain text of a limit passes just as well when the code has a fault,
 * unless it also looks for that line in the log. A test file mocks the
 * logger with `loggerModule`, and calls `failOnParserFault` once.
 */
import { afterEach, beforeEach, expect, vi } from 'vitest'

/** What `markdown-tiptap.ts` logs for a fault: `markdown-parse-error.test.ts` holds the two together. */
export const PARSER_FAULT_MESSAGE =
  'the markdown parser threw an error it should not, and the markdown is kept as plain text'

export const logged = { warn: vi.fn(), error: vi.fn() }

/** The logger module, with every warning and error kept in `logged`. */
export function loggerModule(): Record<string, unknown> {
  const makeLogger = (): Record<string, unknown> => ({
    trace: () => {},
    debug: () => {},
    info: () => {},
    warn: logged.warn,
    error: logged.error,
    fatal: () => {},
    child: () => makeLogger(),
  })
  return { logger: makeLogger(), createLogger: () => makeLogger() }
}

/** The faults logged since the log was last cleared, at whatever level. */
export function parserFaults(): unknown[][] {
  return [...logged.warn.mock.calls, ...logged.error.mock.calls].filter(
    ([, message]) => message === PARSER_FAULT_MESSAGE
  )
}

/**
 * Clear the log before each test of the file, and fail a test in which a
 * fault was logged. A document stopped at a limit or at its deadline is not
 * one: the deadline's warning is left alone.
 */
export function failOnParserFault(): void {
  beforeEach(() => {
    logged.warn.mockClear()
    logged.error.mockClear()
  })
  afterEach(() => {
    expect(parserFaults()).toEqual([])
  })
}
