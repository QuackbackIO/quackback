import measure from 'fast-string-truncated-width'
import { hasEnvironmentKeyOrUrl, profileOf } from './selection'

export type RecordData = Record<string, unknown>

export function object(value: unknown): value is RecordData {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export interface ErrorDetail {
  code: string
  message: string
  warnings?: string[]
  action?: string
  resource?: string
  workspace?: string
  origin?: string
  approvalArgs?: string[]
  hint?: string
  helpArgs?: string[]
  suggestion?: string
  issueCode?: string
  requiredScope?: string
  requiredPermission?: string
  reason?: string
  serverMessage?: string
  untrusted?: true
  checkCommand?: string
  retryCommand?: string
  retryKey?: string
  retryable?: boolean
  retryAfterSeconds?: number
  limit?: string
  entitlement?: string
  currentPlan?: string
  requiredPlan?: string
  current?: number
  max?: number
  serverCode?: string
  requestId?: string
  invalidFields?: string[]
  record?: number
  file?: string
  line?: number
}

export class Problem extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly exit = 1,
    readonly details: Omit<ErrorDetail, 'code' | 'message'> = {},
    readonly status?: number
  ) {
    super(message)
  }
  toJSON(): ErrorDetail {
    return { code: this.code, message: this.message, ...this.details }
  }
}

// A local check has no verified profile. A literal placeholder cannot select
// a saved workspace. Never echo an unchecked name or look up a credential.
export function localProfile(opts: Pick<Options, 'profile'>) {
  if (profileOf(opts) === undefined) return { flag: '', note: '' }
  const flag = ' --profile "<name>"'
  if (!hasEnvironmentKeyOrUrl()) return { flag, note: ' Use the same profile name.' }
  const note =
    process.platform !== 'win32'
      ? ' Unset QUACKBACK_URL and QUACKBACK_API_KEY to use a profile. Use the same profile name.'
      : ' Saved profiles are unavailable on Windows. Check QUACKBACK_URL and QUACKBACK_API_KEY. To use them, remove --profile and unset QUACKBACK_PROFILE.'
  return { flag, note }
}

type WorkspaceHint = (flag: string) => string

export function localHint(opts: Pick<Options, 'profile'>, describe: WorkspaceHint) {
  const { flag, note } = localProfile(opts)
  return describe(flag) + note
}

// Some ID checks run before the command receives its options. Resolve their
// advice at the same boundary that formats other usage errors.
class WorkspaceUsage extends Problem {
  constructor(readonly describe: WorkspaceHint) {
    super('invalid_usage', describe(''), 2)
  }
}

export function usageMessage(error: Problem, opts: Pick<Options, 'profile'>) {
  return error instanceof WorkspaceUsage ? localHint(opts, error.describe) : error.message
}

export function usage(message: string | WorkspaceHint): never {
  if (typeof message === 'function') throw new WorkspaceUsage(message)
  throw new Problem('invalid_usage', message, 2)
}

/** Only use names from the command registry. Help must never repeat the failed operation. */
export function usageHelp(path: string) {
  return path && path !== 'help'
    ? {
        hint: `Run quackback ${path} --help.`,
        helpArgs: ['commands', ...path.split(' '), '--json'],
      }
    : { hint: 'Run quackback --help.', helpArgs: ['--help', '--json'] }
}

export function failure(e: unknown): Problem {
  if (e instanceof Problem) return e
  return new Problem(
    'unexpected_error',
    'The command could not be completed. No diagnostic data was sent.'
  )
}

export interface Result {
  data: unknown
  meta?: RecordData
  error?: ErrorDetail
  exit?: number
  human?: string
}

export interface Options {
  json?: boolean
  human?: boolean
  noInput?: boolean
  yes?: boolean
  verbose?: boolean
  profile?: string
  fields?: string
  limit?: string
  cursor?: string
  all?: boolean
  maxPages?: string
  board?: string
  tags?: string
  status?: string
  category?: string
  locale?: string
  search?: string
  sort?: string
  published?: string
  from?: string
  to?: string
  map?: string
  writeMap?: string
  includeLabels?: boolean
  out?: string
  report?: string
  batch?: string
  inventory?: string
  file?: string
  workspaceName?: string
  adminName?: string
  adminEmail?: string
  url?: string
  store?: string
  device?: string
  localOnly?: boolean
  revoke?: boolean
  withToken?: boolean
  replace?: boolean
  default?: boolean
  cloud?: boolean
  newWorkspace?: boolean
  browser?: boolean
  manual?: boolean
  destinations?: boolean
  exitCode?: boolean
  dryRun?: boolean
  updateDrafts?: boolean
  record?: string
  postsOnly?: boolean
  allowExcludedPages?: boolean
  skipUnsupportedPages?: boolean
  wait?: string
  retryKey?: string
  key?: string
  notify?: string
  title?: string
  period?: string
  flow?: string
  brandingRemoval?: boolean
  showUrl?: boolean
  data?: string
  query?: string
  consent?: boolean
  showSecrets?: boolean
  method?: string
  unassign?: boolean
}

export function sanitize(value: unknown): string {
  // User content may contain terminal controls, escape sequences or bidi overrides.
  return String(value ?? '').replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, ' ')
}

export class InvalidRange extends Problem {
  constructor(flag: string, max: number) {
    super('invalid_usage', `--${flag} must be a whole number from 1 to ${max}.`, 2)
  }
}

export function positive(
  str: string | undefined,
  fallback: number,
  max: number,
  flag: string
): number {
  if (str === undefined) return fallback
  if (!/^[1-9]\d*$/.test(str) || Number(str) > max) throw new InvalidRange(flag, max)
  return Number(str)
}

function terminalWidth() {
  return Math.max(24, process.stdout.columns || 80)
}

/** Word-wrap static help, keeping continuation lines under their label. */
export function labelled(label: string, message: string, indent = 0): string {
  const limit = terminalWidth()
  if (label && limit - indent < 20) return label + '\n' + labelled('', message, 2)
  const start = label.padEnd(indent)
  const padding = ' '.repeat(start.length)
  const lines = []
  let line = start
  for (const word of message.split(' ')) {
    if (line.length > start.length && measure(line + ' ' + word).width > limit) {
      lines.push(line)
      line = padding
    }
    line += (line.length > start.length ? ' ' : '') + word
  }
  return [...lines, line].join('\n')
}

function cell(value: string, limit: number, pad = false) {
  const { width, index, ellipsed } = measure(value, { limit, ellipsis: '…' })
  const text = value.slice(0, index) + (ellipsed ? '…' : '')
  if (!pad) return text
  // A double-width character can leave an extra cell before the ellipsis.
  const used = ellipsed ? measure(text).width : width
  return text + ' '.repeat(Math.max(0, limit - used))
}

export function table(
  rows: RecordData[],
  fields: string[],
  headings?: Record<string, string>
): string {
  if (rows.length === 0) return 'No results.'
  const columns = headings
    ? fields.map((field) => (Object.hasOwn(headings, field) ? headings[field]! : field))
    : fields
  const text = [
    columns,
    ...rows.map((row) =>
      fields.map((col) => {
        const v = row[col]
        return sanitize(typeof v === 'object' && v !== null ? JSON.stringify(v) : v)
      })
    ),
  ]
  const sizes = columns.map((name) => name.length)
  for (const row of text) {
    for (const [i, value] of row.entries()) {
      sizes[i] = Math.max(sizes[i]!, measure(value, { limit: 62 }).width)
    }
  }
  const limit = terminalWidth()
  let excess = sizes.reduce((width, size) => width + size + 2, -2) - limit
  // Prefer one row per result when we can still show a useful label.
  // On post lists leave room for the title before shortening it.
  for (const column of ['board', 'title', 'name', 'content', 'description']) {
    if (excess <= 0) break
    if (column === 'board' && !headings) continue
    const index = columns.indexOf(column)
    if (index < 0) continue
    const minimum = column === 'board' ? Math.max(8, Math.floor(limit / 8)) : 16
    const shrink = Math.min(excess, Math.max(0, sizes[index]! - minimum))
    sizes[index] = sizes[index]! - shrink
    excess -= shrink
  }
  if (excess > 0) {
    // A wrapped ID is easy to copy incorrectly. Give it its own line on
    // narrow screens, and keep each value with the corresponding field name.
    const indent = Math.max(...columns.map((col) => col.length)) + 2
    return text
      .slice(1)
      .map((row) =>
        row
          .map((value, i) => {
            const key = columns[i]!
            if (/id$/i.test(key) && value.length > limit - indent) return key + '\n' + value
            return (key.padEnd(indent) + cell(value, limit - indent)).trimEnd()
          })
          .join('\n')
      )
      .join('\n\n')
  }
  return text
    .map((r) =>
      r
        .map((value, i) => cell(value, sizes[i]!, true))
        .join('  ')
        .trimEnd()
    )
    .join('\n')
}

export function display(result: Result, json: boolean): number {
  if (json) {
    const envelope = {
      schemaVersion: 1,
      data: result.data,
      error: result.error ?? null,
      meta: result.meta ?? {},
    }
    process.stdout.write(JSON.stringify(envelope) + '\n')
  } else {
    const output = result.human ?? (result.data == null ? '' : JSON.stringify(result.data, null, 2))
    if (output)
      process.stdout.write(
        output.replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, ' ') + '\n'
      )
    if (result.error) {
      for (const warning of result.error.warnings ?? [])
        process.stderr.write(sanitize(warning) + '\n')
      process.stderr.write(
        `Error (${sanitize(result.error.code)}): ${sanitize(result.error.message)}\n`
      )
      const refusal = result.error.serverMessage ?? result.error.reason
      if (refusal) process.stderr.write('Server (untrusted)  ' + sanitize(refusal) + '\n')
      if (result.error.hint) process.stderr.write(sanitize(result.error.hint) + '\n')
      if (result.error.code === 'server_error' && result.error.requestId)
        process.stderr.write('Request ID  ' + sanitize(result.error.requestId) + '\n')
    }
  }
  return result.exit ?? (result.error ? 1 : 0)
}
