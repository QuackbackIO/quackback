#!/usr/bin/env bun
/**
 * Log hygiene gate: a structured log call must not carry personal data or a
 * credential in a field the shared logger leaves in the line.
 *
 * The logger (packages/logger) removes a fixed list of field names from every
 * line. Pino matches those names exactly, so `email` is removed while
 * `userEmail`, `recipient_email` or `sender: senderEmail` pass straight
 * through. This check reads every logger call in server source and reports a
 * field when:
 *   - its name, or the name of the variable or property it is assigned from,
 *     contains a sensitive word (email, password, token, secret,
 *     authorization, cookie, api key), and
 *   - the name does not mark the value as derived (masked, hashed, an id, a
 *     count, a flag, ...), and the value is not visibly derived (a literal, a
 *     `.length`, a comparison, a call to a mask or hash helper), and
 *   - a probe line written through the real logger still contains the field.
 *
 * The fix is to log an id, or a masked or hashed form under a name that says
 * so (`email_masked: safeEmail(email)`), or to use a field name the logger
 * removes.
 *
 * Usage: bun run --cwd apps/web check:log-hygiene
 */
import { readFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { parse } from '@babel/parser'
import { createLogger } from '@quackback/logger'

type Node = { type: string; loc?: { start: { line: number } }; [key: string]: unknown }

const LOG_METHODS = new Set(['trace', 'debug', 'info', 'warn', 'error', 'fatal'])

/** Words that mark a name as holding personal data or a credential. */
const SENSITIVE_WORDS = new Set([
  'email',
  'emails',
  'password',
  'passwords',
  'passwd',
  'token',
  'tokens',
  'secret',
  'secrets',
  'authorization',
  'cookie',
  'cookies',
  'apikey',
  'apikeys',
])

/**
 * A name describes the value, rather than carrying it, when it ends with one
 * of these words: `email_masked`, `token_id`, `email_type`, `tokens_used`.
 * Position matters. `token_id` is an id, while `id_token` is a token.
 */
const DERIVED_LAST_WORDS = new Set([
  'masked',
  'redacted',
  'hash',
  'hashed',
  'fingerprint',
  'id',
  'ids',
  'type',
  'types',
  'kind',
  'domain',
  'domains',
  'count',
  'counts',
  'length',
  'status',
  'state',
  'present',
  'configured',
  'enabled',
  'verified',
  'missing',
  'expired',
  'expires',
  'expiry',
  'ttl',
  'at',
  'reason',
  'paused',
  'sent',
  'template',
  'used',
  'usage',
  'budget',
  'limit',
])

/**
 * Or when it starts with one of these: `has_password`, `is_token_valid`, and
 * the model usage counters `prompt_tokens`, `max_tokens`, `total_tokens`.
 */
const DERIVED_FIRST_WORDS = new Set([
  'has',
  'is',
  'masked',
  'hashed',
  'redacted',
  'prompt',
  'completion',
  'total',
  'max',
  'estimated',
  'cached',
])

/** Helpers whose result is a masked form, a digest, a number or a flag. */
const DERIVING_CALL = /^(safe|mask|redact|hash|count|is|has|Boolean$|Number$)/

const WRAPPERS = new Set([
  'ParenthesizedExpression',
  'TSNonNullExpression',
  'TSAsExpression',
  'TSSatisfiesExpression',
  'TSTypeAssertion',
])

/**
 * Fields that carry a credential on purpose. Each entry names one field in one
 * file and says why the line must hold the value.
 */
const ALLOWED: ReadonlyArray<{ file: string; field: string; reason: string }> = [
  {
    file: 'apps/web/src/lib/server/domains/onboarding/headless-setup.ts',
    field: 'setup_token',
    reason:
      'The generated first-run setup token is shown to the operator once, in the log, ' +
      'and stops working when the first admin exists.',
  },
]

export interface Finding {
  file: string
  line: number
  field: string
}

/** Split `recipientEmail`, `recipient_email` or `recipient-email` into words. */
export function words(name: string): string[] {
  return name
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((w) => w.toLowerCase())
}

function saysDerived(name: string): boolean {
  const parts = words(name)
  if (parts.length === 0) return false
  return DERIVED_FIRST_WORDS.has(parts[0]) || DERIVED_LAST_WORDS.has(parts[parts.length - 1])
}

export function isSensitiveName(name: string): boolean {
  if (saysDerived(name)) return false
  const parts = words(name)
  if (parts.some((w) => SENSITIVE_WORDS.has(w))) return true
  return parts.some((w, i) => w === 'api' && (parts[i + 1] === 'key' || parts[i + 1] === 'keys'))
}

const PROBE = 'log-hygiene-probe-value'
const probeResults = new Map<string, boolean>()

/**
 * Whether the shared logger leaves a field at this path in the emitted line.
 * Asked of the real logger so the answer tracks its redaction list.
 */
export function survivesRedaction(fieldPath: string[]): boolean {
  const cacheKey = JSON.stringify(fieldPath)
  const known = probeResults.get(cacheKey)
  if (known !== undefined) return known
  let line = ''
  const logger = createLogger({
    level: 'info',
    destination: { write: (s: string) => void (line = s) },
  })
  const record: Record<string, unknown> = {}
  let cursor = record
  fieldPath.forEach((key, i) => {
    if (i === fieldPath.length - 1) {
      cursor[key] = PROBE
    } else {
      const next: Record<string, unknown> = {}
      cursor[key] = next
      cursor = next
    }
  })
  logger.info(record, 'probe')
  const survives = line.includes(PROBE)
  probeResults.set(cacheKey, survives)
  return survives
}

function unwrap(node: Node): Node {
  let current = node
  while (WRAPPERS.has(current.type)) current = current.expression as Node
  return current
}

function isMember(node: Node): boolean {
  return node.type === 'MemberExpression' || node.type === 'OptionalMemberExpression'
}

/** `x.name` gives `name`; a computed access gives null. */
function memberName(node: Node): string | null {
  const property = node.property as Node
  return !node.computed && property.type === 'Identifier' ? (property.name as string) : null
}

/**
 * The names a value is read from: `senderEmail`, `user.email`,
 * `input.email ?? fallbackEmail`. Empty when its source cannot be named.
 */
function sourceNames(node: Node): string[] {
  const expr = unwrap(node)
  if (expr.type === 'Identifier') return [expr.name as string]
  if (isMember(expr)) {
    const name = memberName(expr)
    return name ? [name] : []
  }
  if (expr.type === 'ConditionalExpression') {
    return [...sourceNames(expr.consequent as Node), ...sourceNames(expr.alternate as Node)]
  }
  if (expr.type === 'LogicalExpression') {
    return [...sourceNames(expr.left as Node), ...sourceNames(expr.right as Node)]
  }
  return []
}

/** A value that cannot carry the raw datum whatever its field is called. */
function isDerivedValue(node: Node): boolean {
  const expr = unwrap(node)
  switch (expr.type) {
    case 'StringLiteral':
    case 'NumericLiteral':
    case 'BooleanLiteral':
    case 'NullLiteral':
      return true
    case 'TemplateLiteral':
      return (expr.expressions as Node[]).length === 0
    case 'UnaryExpression':
      return expr.operator === '!' || expr.operator === 'typeof'
    case 'BinaryExpression':
      // Comparisons and arithmetic give a flag or a number; `+` may join text.
      return expr.operator !== '+'
    case 'LogicalExpression':
      return isDerivedValue(expr.left as Node) && isDerivedValue(expr.right as Node)
    case 'ConditionalExpression':
      return isDerivedValue(expr.consequent as Node) && isDerivedValue(expr.alternate as Node)
    case 'MemberExpression':
    case 'OptionalMemberExpression':
      return memberName(expr) === 'length'
    case 'CallExpression':
    case 'OptionalCallExpression': {
      const callee = unwrap(expr.callee as Node)
      const name =
        callee.type === 'Identifier'
          ? (callee.name as string)
          : isMember(callee)
            ? memberName(callee)
            : null
      return name !== null && DERIVING_CALL.test(name)
    }
    default:
      return false
  }
}

function isLoggerCall(node: Node): boolean {
  if (node.type !== 'CallExpression' && node.type !== 'OptionalCallExpression') return false
  const callee = node.callee as Node
  if (!isMember(callee)) return false
  const method = memberName(callee)
  if (!method || !LOG_METHODS.has(method)) return false
  const target = callee.object as Node
  return !(target.type === 'Identifier' && target.name === 'console')
}

function keyName(prop: Node): string | null {
  if (prop.computed) return null
  const key = prop.key as Node
  if (key.type === 'Identifier') return key.name as string
  if (key.type === 'StringLiteral') return key.value as string
  return null
}

function walk(node: unknown, visit: (node: Node) => void): void {
  if (Array.isArray(node)) {
    for (const child of node) walk(child, visit)
    return
  }
  if (!node || typeof node !== 'object' || typeof (node as Node).type !== 'string') return
  visit(node as Node)
  for (const [key, value] of Object.entries(node as Node)) {
    if (key === 'loc' || key === 'leadingComments' || key === 'trailingComments') continue
    if (value && typeof value === 'object') walk(value, visit)
  }
}

const LOG_CALL = /\.(?:trace|debug|info|warn|error|fatal)\s*\(/

/** Findings in one source file's text. */
export function findInSource(file: string, text: string): Finding[] {
  if (!LOG_CALL.test(text)) return []
  const ast = parse(text, {
    sourceType: 'module',
    plugins: ['typescript', 'jsx'],
    errorRecovery: true,
  })
  const findings: Finding[] = []
  const report = (node: Node, field: string) =>
    findings.push({ file, line: node.loc?.start.line ?? 0, field })

  const checkObject = (object: Node, parents: string[]) => {
    for (const prop of object.properties as Node[]) {
      if (prop.type !== 'ObjectProperty') continue
      const key = keyName(prop)
      if (key === null) continue
      const value = unwrap(prop.value as Node)
      if (value.type === 'ObjectExpression') {
        checkObject(value, [...parents, key])
        continue
      }
      if (isDerivedValue(value)) continue
      const carriesSensitive =
        isSensitiveName(key) || (!saysDerived(key) && sourceNames(value).some(isSensitiveName))
      if (carriesSensitive && survivesRedaction([...parents, key])) report(prop, key)
    }
  }

  walk(ast.program, (node) => {
    if (!isLoggerCall(node)) return
    const first = (node.arguments as Node[])[0]
    if (first && unwrap(first).type === 'ObjectExpression') checkObject(unwrap(first), [])
  })
  return findings
}

/** Server source files: tracked TypeScript outside tests, e2e and tooling. */
export function isCheckedFile(file: string): boolean {
  if (!/^(apps|packages)\/[^/]+\/src\/.+\.tsx?$/.test(file)) return false
  if (/(^|\/)(__tests__|__mocks__|e2e|test-utils)\//.test(file)) return false
  return !/\.(test|spec|d)\.tsx?$/.test(file)
}

function main(): void {
  const repoRoot = path.resolve(import.meta.dirname, '..', '..', '..')
  const files = execFileSync('git', ['ls-files', 'apps', 'packages'], {
    cwd: repoRoot,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  })
    .split('\n')
    .filter(isCheckedFile)

  const findings = files
    .flatMap((file) => findInSource(file, readFileSync(path.join(repoRoot, file), 'utf8')))
    .filter((f) => !ALLOWED.some((a) => a.file === f.file && a.field === f.field))

  if (findings.length === 0) {
    process.stdout.write(`log hygiene: ${files.length} files checked, no findings\n`)
    return
  }
  for (const f of findings) {
    process.stderr.write(`${f.file}:${f.line}  log field "${f.field}"\n`)
  }
  process.stderr.write(
    `\nlog hygiene: ${findings.length} log field(s) may carry personal data or a credential.\n` +
      'Log an id instead, or a masked or hashed form under a name that says so\n' +
      '(email_masked: safeEmail(email)). See apps/web/scripts/check-log-hygiene.ts.\n'
  )
  process.exit(1)
}

if (import.meta.main) main()
