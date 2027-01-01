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
  if (/^\n[ \t]+at /.test(frames)) return frames.slice(1)
}

const CONNECTION_CODES = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'EPIPE',
  'ENOTFOUND',
  'EAI_AGAIN',
  'ETIMEDOUT',
  'CONNECT_TIMEOUT',
  'CONNECTION_CLOSED',
  'CONNECTION_ENDED',
  'CONNECTION_DESTROYED',
])
const PG_LEVEL = /^(ERROR|FATAL|PANIC|WARNING|NOTICE|INFO|LOG|DEBUG)$/

// These messages name objects, limits and addresses. Others can quote bound
// values, including a to_tsquery input (42601, 54000) or a role name (42704).
const SAFE_CLASS = /^(08|25|26|28|3D|40|53|55|57|58)[0-9A-Z]{3}$/
const SAFE_CODE = /^(XX001|XX002|54001|54011|54023|42P01|42703|42883|42804|42501|42P18)$/

function hasDriverCode(fields: Record<string, unknown>, code: string): boolean {
  const bound =
    typeof fields.query === 'string' &&
    (Array.isArray(fields.params) || Array.isArray(fields.parameters))
  if (bound && CONNECTION_CODES.has(code)) return true
  if (!/^[0-9A-Z]{5}$/.test(code)) return false
  return (
    (typeof fields.severity === 'string' && PG_LEVEL.test(fields.severity)) ||
    typeof fields.constraint_name === 'string' ||
    typeof fields.routine === 'string' ||
    (bound && /^([0-9]|F0|HV|P0|XX)/.test(code))
  )
}

// Cuts at an exact quote of a nested message, not at a reworded or shortened one.
function beforeQuote(message: string, nested: string[]): string {
  let end = message.length
  for (const quote of ['Failed query:', ...nested]) {
    if (!quote) continue
    const start = message.indexOf(quote)
    if (start >= 0) end = Math.min(start, end)
  }
  return end === message.length ? message : message.slice(0, end).trimEnd().replace(/:$/, '')
}

interface Report {
  log: DatabaseErrorLog
  sentence: string
  // Only database failures supply quotes to remove from an enclosing message.
  originals: string[]
}

function visit(
  error: unknown,
  seen: Set<object>,
  underQuery = false,
  parentQuery?: string
): Report | undefined {
  if (!error || typeof error !== 'object' || seen.has(error)) return
  seen.add(error)
  const fields = error as Record<string, unknown>
  const { query } = fields
  const message = typeof fields.message === 'string' ? fields.message : ''
  const name = typeof fields.name === 'string' ? fields.name : 'Error'
  const type = error.constructor?.name ?? name
  const code = typeof fields.code === 'string' ? fields.code : ''
  const wrapped = name === 'DrizzleQueryError' || type === 'DrizzleQueryError'
  const driver =
    !wrapped &&
    (underQuery ||
      name === 'PostgresError' ||
      type === 'PostgresError' ||
      hasDriverCode(fields, code))
  const database = driver || wrapped || isFailedQuery(message)
  const sql = database && typeof query === 'string' ? query : undefined
  // Anything beneath a database failure can quote the value it failed on.
  const below = driver || wrapped || message.startsWith('Failed query:')
  const cause = visit(fields.cause, seen, below, sql)
  const members: Report[] = Array.isArray(fields.errors)
    ? fields.errors.flatMap((item) => visit(item, seen, below, sql) ?? [])
    : []
  seen.delete(error)
  const originals = [...(cause?.originals ?? []), ...members.flatMap((item) => item.originals)]
  if (!database && !originals.length) {
    return { log: { name, type, message }, sentence: message, originals: [] }
  }

  const diagnostics: Record<string, string> = {}
  for (const key of DIAGNOSTIC_FIELDS) {
    const value = fields[key]
    if (typeof value === 'string') diagnostics[key] = value
  }
  const sentence = driver || wrapped ? '' : beforeQuote(message, originals)
  const safeDriver =
    driver && (SAFE_CLASS.test(code) || SAFE_CODE.test(code) || CONNECTION_CODES.has(code))
  const statement = sql && sql !== parentQuery ? `Failed query: ${sql}` : undefined
  const summary = [
    sentence,
    driver && code,
    diagnostics.constraint_name ?? diagnostics.constraint,
    safeDriver && message,
    cause?.log.message,
    ...members.map((item) => item.log.message),
    statement,
  ].filter(Boolean)
  const log = {
    type,
    name,
    ...diagnostics,
    message:
      !driver && !sql && !originals.length && isFailedQuery(message)
        ? withoutParams(message)
        : summary.join(': ') || 'Database error',
    stack: stackFrames(fields),
    query: sql === parentQuery ? undefined : sql,
    cause: cause?.log,
    aggregateErrors: members.length ? members.map((item) => item.log) : undefined,
  }
  return { log, sentence: sentence || cause?.sentence || '', originals: [...originals, message] }
}

/** Only copy known diagnostics. Never include detail, hint or where. */
export function databaseErrorForLog(error: unknown): DatabaseErrorLog | undefined {
  const report = visit(error, new Set())
  return report?.originals.length ? report.log : undefined
}

/** Stored reasons shown to users keep the application sentence, without SQL. */
export function errorMessageForDisplay(error: unknown, fallback?: string): string {
  if (isFailedQuery(error)) return beforeQuote(error, []) || fallback || 'Database error'
  const report = visit(error, new Set())
  if (report?.originals.length) return report.sentence || fallback || 'Database error'
  return error instanceof Error ? error.message : (fallback ?? String(error))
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
