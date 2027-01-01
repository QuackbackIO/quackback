// Services sometimes quote the query builder's error in their own message.
export function isFailedQuery(message: unknown): message is string {
  return typeof message === 'string' && message.includes('Failed query:')
}

function withoutParams(message: string): string {
  const start = message.indexOf('params:', message.indexOf('Failed query:'))
  return start < 0 ? message : message.slice(0, start).trimEnd()
}

const DIAGNOSTIC_FIELDS = [
  'code',
  'severity',
  'routine',
  'constraint',
  'constraint_name',
  'table',
  'table_name',
  'column',
  'column_name',
] as const

interface DatabaseErrorLog {
  type: string
  name: string
  message: string
  stack?: string
  query?: string
  cause?: DatabaseErrorLog
  aggregateErrors?: DatabaseErrorLog[]
}

// Remove the complete original header before keeping frames. A parameter can
// itself contain newlines and convincing stack frames.
function stackFrames(error: Record<string, unknown>): string | undefined {
  const { stack, message } = error
  if (typeof stack !== 'string' || typeof message !== 'string') return
  const start = stack.indexOf(message)
  if (start < 0 || stack.slice(0, start).includes('\n')) return
  const frames = stack.slice(start + message.length)
  if (frames.startsWith('\n')) return frames.slice(1)
}

/** Only copy known diagnostics. Driver messages, details and even hints can quote row values. */
export function databaseErrorForLog(error: unknown): DatabaseErrorLog | undefined {
  return visit(error, new Set())
}

function visit(
  error: unknown,
  seen: Set<object>,
  underQuery = false,
  parentQuery?: string
): DatabaseErrorLog | undefined {
  if (!error || typeof error !== 'object' || seen.has(error)) return
  seen.add(error)
  const fields = error as Record<string, unknown>
  const { message, query, code, severity } = fields
  const name = typeof fields.name === 'string' ? fields.name : 'Error'
  const type = error.constructor?.name ?? name
  const driver =
    name === 'PostgresError' ||
    type === 'PostgresError' ||
    (typeof code === 'string' &&
      /^[0-9A-Z]{5}$/.test(code) &&
      (typeof severity === 'string' ||
        typeof fields.constraint_name === 'string' ||
        typeof fields.routine === 'string')) ||
    (typeof query === 'string' && Array.isArray(fields.parameters))
  const wrapped =
    name === 'DrizzleQueryError' ||
    type === 'DrizzleQueryError' ||
    (typeof query === 'string' && Array.isArray(fields.params))
  const database = underQuery || driver || wrapped || isFailedQuery(message)
  const sql = (driver || wrapped) && typeof query === 'string' ? query : undefined
  const cause = visit(fields.cause, seen, database, sql)
  const aggregateErrors = Array.isArray(fields.errors)
    ? fields.errors.flatMap((item) => visit(item, seen) ?? [])
    : []
  if (!database && !cause && !aggregateErrors.length) return

  const diagnostics: Record<string, string> = {}
  if (database) {
    for (const key of DIAGNOSTIC_FIELDS) {
      const value = fields[key]
      if (typeof value === 'string') diagnostics[key] = value
    }
  }
  // Prefer the structured query. The same SQL can occur again on the
  // driver, and an outer exception can quote the driver's entire message.
  let statement: string | undefined
  if (sql && sql !== parentQuery) statement = `Failed query: ${sql}`
  else if (!driver && !cause && !aggregateErrors.length && isFailedQuery(message)) {
    statement = withoutParams(message)
  }
  const summary = [
    diagnostics.code,
    diagnostics.constraint_name ?? diagnostics.constraint,
    cause?.message,
    ...aggregateErrors.map((item) => item.message),
    statement,
  ].filter(Boolean)
  return {
    type,
    name,
    ...diagnostics,
    message: summary.join(': ') || 'Database error',
    stack: stackFrames(fields),
    query: sql === parentQuery ? undefined : sql,
    cause,
    aggregateErrors: aggregateErrors.length ? aggregateErrors : undefined,
  }
}

/** For logs and stored failures that only accept text. */
export function errorMessageForLog(error: unknown, fallback?: string): string {
  if (typeof error === 'string')
    return isFailedQuery(error) ? withoutParams(error) : (fallback ?? error)
  return (
    databaseErrorForLog(error)?.message ??
    (error instanceof Error ? error.message : (fallback ?? String(error)))
  )
}
