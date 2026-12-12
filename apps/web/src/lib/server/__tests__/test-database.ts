/**
 * Which database the database tests use: the one TEST_DATABASE_URL names, and
 * no other.
 *
 * There is no default and no second candidate. A test run that cannot use
 * that database fails and says why; it never moves on to DATABASE_URL (the
 * app's variable, which `.env` points at the development database) or to a
 * local server it guesses at.
 *
 * This module opens no connection. Both vitest configs, the run's preflight
 * and the fixture share it, so they cannot disagree about the choice.
 */
import { readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/** The only variable that chooses the database tests run against. */
export const TEST_DATABASE_ENV = 'TEST_DATABASE_URL'

/**
 * Stands in for DATABASE_URL inside test workers when no test database was
 * chosen. Port 1 on loopback is closed, so a test that connects anyway is
 * refused at once and can never reach a real server.
 */
export const NO_TEST_DATABASE_URL = 'postgresql://nobody@127.0.0.1:1/test_database_url_is_not_set'

/**
 * Stands in for PGHOST inside test workers. A connection made with no URL at
 * all (a test that mocks the config but reaches the real `db`) makes the
 * driver fall back to PGHOST, and without one to localhost:5432. The port
 * given here wins over PGPORT. A URL that names its host is not affected.
 */
export const NO_DATABASE_HOST = '127.0.0.1:1'

/**
 * A test database's name is `test` on its own or as a whole word between
 * `_` or `-`: quackback_test, quackback_test_feature, test. Names such as
 * quackback, latest or contest are refused.
 */
const TEST_DATABASE_NAME = /^(?:[a-z0-9]+[_-])*test(?:[_-][a-z0-9]+)*$/i

/** Query parameters the driver would let redirect the connection. */
const REDIRECTING_PARAMETERS = ['host', 'port', 'database', 'db', 'dbname', 'user', 'username']

export type TestDatabaseProblem =
  'unset' | 'empty' | 'malformed' | 'no-database-name' | 'not-a-test-database' | 'redirected'

export type TestDatabaseChoice =
  | {
      ok: true
      /** The connection string, trimmed. */
      url: string
      /** The same, safe to print: password and query string removed. */
      display: string
      database: string
      /** The same server's `postgres` database, for tests that create their own. */
      adminUrl: string
    }
  | { ok: false; problem: TestDatabaseProblem; message: string }

interface ParsedUrl {
  scheme: string
  user: string
  hasPassword: boolean
  hosts: string
  database: string
  query: URLSearchParams
}

function decode(value: string): string {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

/**
 * Split a connection string the way the postgres driver does (authority up to
 * the first `/` or `?`, credentials up to the last `@`), so the name checked
 * here is the name the driver connects to.
 */
function parse(raw: string): ParsedUrl | null {
  const match = /^(postgres(?:ql)?):\/\//i.exec(raw)
  if (!match || /\s/.test(raw)) return null
  const rest = raw.slice(match[0].length)
  const end = rest.search(/[/?]/)
  const authority = end === -1 ? rest : rest.slice(0, end)
  const at = authority.lastIndexOf('@')
  const userinfo = at === -1 ? '' : authority.slice(0, at)
  const colon = userinfo.indexOf(':')
  const hosts = authority.slice(at + 1)
  // An empty host name makes the driver fall back to PGHOST or localhost.
  if (!hosts || hosts.startsWith(':')) return null
  // An `@` after the authority means a password holding a raw `/` or `?` cut
  // the authority short. The driver would connect somewhere unintended, and
  // any part printed could be a piece of the password.
  if (end !== -1 && rest.slice(end).includes('@')) return null
  let tail: URL
  try {
    tail = new URL('postgres://x' + (end === -1 ? '' : rest.slice(end)))
  } catch {
    return null
  }
  return {
    scheme: match[1]!,
    user: colon === -1 ? userinfo : userinfo.slice(0, colon),
    hasPassword: colon !== -1,
    hosts,
    database: decode(tail.pathname).slice(1),
    query: tail.searchParams,
  }
}

/** A URL part is printed only when it is made of ordinary name characters. */
function shown(part: string): string {
  return /^[\w.%:,[\]-]*$/.test(part) ? part : '(hidden)'
}

function render(parsed: ParsedUrl, database: string): string {
  const credentials = parsed.user ? `${shown(parsed.user)}${parsed.hasPassword ? ':***' : ''}@` : ''
  return `${parsed.scheme}://${credentials}${shown(parsed.hosts)}/${shown(database)}`
}

/**
 * A connection string that is safe to print: the password becomes `***` and
 * the query string is dropped. Text that is not a postgres URL is not echoed
 * at all, because a password can sit anywhere in it.
 */
export function maskDatabaseUrl(raw: string): string {
  const parsed = parse(raw.trim())
  if (!parsed) return '(hidden: not a postgres:// URL)'
  return render(parsed, parsed.database)
}

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../../..')

/**
 * Whether a checkout is a linked git worktree (`git worktree add`): there
 * `.git` is a file that points at the main checkout, not a directory.
 */
export function isLinkedWorktree(repoRoot: string = REPO_ROOT): boolean {
  try {
    return statSync(path.join(repoRoot, '.git')).isFile()
  } catch {
    return false
  }
}

let thisCheckoutIsLinked: boolean | undefined

/**
 * The one command that prepares a checkout's test database. `bun run setup`
 * is for the main checkout only: in a linked worktree it would start from the
 * example .env and migrate the development database, so there the command is
 * the worktree bootstrap, which gives the worktree databases of its own.
 */
export function setupCommand(linkedWorktree: boolean): string {
  return linkedWorktree ? 'bun run worktree:bootstrap' : 'bun run setup'
}

/** How to choose a test database, for the end of every refusal. */
export function howToSetTestDatabase(linkedWorktree: boolean): string {
  const command = setupCommand(linkedWorktree)
  return [
    `Set ${TEST_DATABASE_ENV} to a migrated test database. \`${command}\` creates one and`,
    `writes it to .env, where the test run reads it.` +
      (linkedWorktree
        ? ' This checkout is a linked git worktree: do not run \`bun run setup\` in it.'
        : ''),
    `To do it by hand, with a test database of your own:`,
    `  export ${TEST_DATABASE_ENV}=postgresql://USER:PASSWORD@HOST:PORT/quackback_test`,
    `  DATABASE_URL="$${TEST_DATABASE_ENV}" bun run db:migrate`,
  ].join('\n')
}

export interface ChooseOptions {
  /** Defaults to whether this checkout is one. */
  linkedWorktree?: boolean
}

/**
 * Choose the test database from an environment. Only TEST_DATABASE_URL is
 * read: DATABASE_URL never stands in, whatever it holds.
 */
export function chooseTestDatabase(
  env: Record<string, string | undefined> = process.env,
  options: ChooseOptions = {}
): TestDatabaseChoice {
  const linked = options.linkedWorktree ?? (thisCheckoutIsLinked ??= isLinkedWorktree())
  const refuse = (problem: TestDatabaseProblem, summary: string): TestDatabaseChoice => ({
    ok: false,
    problem,
    message: `${summary}\n${howToSetTestDatabase(linked)}`,
  })
  const raw = env[TEST_DATABASE_ENV]
  if (raw === undefined) {
    return refuse(
      'unset',
      `${TEST_DATABASE_ENV} is not set, so there is no database for the database tests.` +
        (env.DATABASE_URL ? ' DATABASE_URL is set, but tests never use it.' : '')
    )
  }
  const url = raw.trim()
  if (!url) {
    return refuse(
      'empty',
      `${TEST_DATABASE_ENV} is set but empty. A shell expands an unset variable to nothing: ` +
        `\`export DATABASE_URL=... ${TEST_DATABASE_ENV}=$DATABASE_URL\` on one line does that.`
    )
  }
  const parsed = parse(url)
  if (!parsed) {
    return refuse(
      'malformed',
      `${TEST_DATABASE_ENV} is not a usable postgres:// or postgresql:// URL (its value is ` +
        `not shown, because a password can sit anywhere in it). Percent-encode any ` +
        `"@", "/" or "?" in the password.`
    )
  }
  const display = render(parsed, parsed.database)
  if (!parsed.database) {
    return refuse(
      'no-database-name',
      `${TEST_DATABASE_ENV} (${display}) names no database, so the driver would pick one itself.`
    )
  }
  if (parsed.hosts.includes(',')) {
    return refuse(
      'redirected',
      `${TEST_DATABASE_ENV} (${display}) lists several hosts. Name exactly one server.`
    )
  }
  const redirect = REDIRECTING_PARAMETERS.find((name) => parsed.query.has(name))
  if (redirect) {
    return refuse(
      'redirected',
      `${TEST_DATABASE_ENV} (${display}) carries a "${redirect}" query parameter, which would ` +
        `send the connection somewhere other than the URL says. Remove it.`
    )
  }
  if (!TEST_DATABASE_NAME.test(parsed.database)) {
    return refuse(
      'not-a-test-database',
      `${TEST_DATABASE_ENV} (${display}) is not a test database: tests only run against a ` +
        `database whose name has the word "test" in it, such as quackback_test. ` +
        `"${shown(parsed.database)}" does not.`
    )
  }
  return {
    ok: true,
    url,
    display,
    database: parsed.database,
    adminUrl: adminUrlFor(url),
  }
}

/** The `postgres` database on the same server, with the same credentials. */
function adminUrlFor(url: string): string {
  const start = url.indexOf('://') + 3
  const slash = url.indexOf('/', start)
  const query = url.indexOf('?', start)
  const head = url.slice(0, slash)
  return `${head}/postgres${query === -1 ? '' : url.slice(query)}`
}

/** The choice, or a thrown error that says what to do. */
export function requireTestDatabase(
  env: Record<string, string | undefined> = process.env
): Extract<TestDatabaseChoice, { ok: true }> {
  const choice = chooseTestDatabase(env)
  if (!choice.ok) throw new Error(choice.message)
  return choice
}

/**
 * The TEST_DATABASE_URL line of a `.env` file, or undefined when the file has
 * none or leaves it empty. Reads that one variable and nothing else.
 */
export function testDatabaseUrlFromDotenv(text: string): string | undefined {
  let value: string | undefined
  for (const raw of text.split(/\r?\n/)) {
    const match = /^\s*(?:export\s+)?TEST_DATABASE_URL\s*=(.*)$/.exec(raw)
    if (!match) continue
    const found = match[1]!.trim()
    const quoted = /^(['"])(.*)\1(?:\s+#.*)?$/.exec(found)
    // An unquoted value ends at a comment that follows whitespace.
    value = quoted ? quoted[2]! : found.replace(/\s+#.*$/, '')
  }
  return value || undefined
}

/**
 * The environment a test run chooses its database from: the process's own,
 * plus TEST_DATABASE_URL from the checkout's `.env` when the process has none.
 *
 * `bun run test` does not pass `.env` to vitest, and `bun run setup` writes
 * the variable there, so this is what makes setup-then-test work. A value in
 * the process environment always wins, an empty one included: an empty
 * TEST_DATABASE_URL is a mistake to report, not a reason to look elsewhere.
 * Nothing else is read from `.env`, so the development DATABASE_URL in it
 * never reaches a test.
 */
export function testRunEnvironment(
  repoRoot: string,
  env: Record<string, string | undefined> = process.env,
  readFile: (file: string) => string = (file) => readFileSync(file, 'utf8')
): { env: Record<string, string | undefined>; fromDotenv: boolean } {
  if (env[TEST_DATABASE_ENV] !== undefined) return { env, fromDotenv: false }
  let text: string
  try {
    text = readFile(path.join(repoRoot, '.env'))
  } catch {
    return { env, fromDotenv: false }
  }
  const value = testDatabaseUrlFromDotenv(text)
  if (value === undefined) return { env, fromDotenv: false }
  return { env: { ...env, [TEST_DATABASE_ENV]: value }, fromDotenv: true }
}

/** The chosen URL, or a thrown error that says what to do. */
export function requireTestDatabaseUrl(
  env: Record<string, string | undefined> = process.env
): string {
  return requireTestDatabase(env).url
}

/**
 * What a vitest config hands its workers. DATABASE_URL is always replaced:
 * with the chosen test database, or with an address nothing listens on, so a
 * DATABASE_URL inherited from the shell or `.env` never reaches a test.
 *
 * Tests that create their own databases use DRIFT_CHECK_DATABASE_URL. Unless
 * that is set by hand it is the test database's own server.
 *
 * TEST_DATABASE_URL is handed on when a database was chosen, so a value that
 * came from `.env` reaches the workers too. PGHOST is always a closed port,
 * so a connection opened with no URL cannot reach a server either.
 */
export function testDatabaseEnv(
  env: Record<string, string | undefined> = process.env
): Record<string, string> {
  const choice = chooseTestDatabase(env)
  const admin = env.DRIFT_CHECK_DATABASE_URL?.trim()
  return {
    ...(choice.ok ? { [TEST_DATABASE_ENV]: choice.url } : {}),
    PGHOST: NO_DATABASE_HOST,
    DATABASE_URL: choice.ok ? choice.url : NO_TEST_DATABASE_URL,
    DRIFT_CHECK_DATABASE_URL: admin || (choice.ok ? choice.adminUrl : NO_TEST_DATABASE_URL),
  }
}

/**
 * One line saying why: the error's message and those of its causes. The ORM
 * wraps the driver's error, and the driver reports a refused connection as an
 * AggregateError with an empty message, so the useful text is often inside.
 */
function reasonOf(error: unknown): string {
  const parts: string[] = []
  let current: unknown = error
  for (let depth = 0; current != null && depth < 5; depth++) {
    const node = current as { message?: unknown; code?: unknown; cause?: unknown; errors?: unknown }
    const text = typeof current === 'string' ? current : String(node.message ?? '')
    const line = text.split('\n')[0]!.trim()
    const code = typeof node.code === 'string' ? node.code : ''
    const part = code && !line.includes(code) ? `${code}${line ? ` ${line}` : ''}` : line
    if (part && !parts.includes(part)) parts.push(part)
    current = node.cause ?? (Array.isArray(node.errors) ? node.errors[0] : undefined)
  }
  return (parts.join(': ') || 'unknown error').slice(0, 400)
}

/**
 * The error for a chosen test database that cannot be used: unreachable,
 * wrong password, missing, or not migrated to this checkout.
 *
 * Only the reason's text is kept, with the URL masked wherever it appears;
 * the driver's own error object is not attached.
 */
export function testDatabaseFailure(
  choice: { url: string; display: string },
  error: unknown
): Error {
  const reason = reasonOf(error).split(choice.url).join(choice.display)
  return new Error(
    [
      `The test database ${choice.display} cannot be used: ${reason}.`,
      `No other database was tried. Check it is running (\`docker compose up -d postgres\`) and`,
      `that ${TEST_DATABASE_ENV} has the right host, port, password and database name, then`,
      `migrate it to this checkout:`,
      `  DATABASE_URL="$${TEST_DATABASE_ENV}" bun run db:migrate`,
    ].join('\n')
  )
}

/**
 * For a suite that opens its own connection: the error to throw when its
 * setup fails, so the file fails instead of skipping. Says that no test
 * database was chosen when that is the cause.
 */
export function testDatabaseUnusable(
  error: unknown,
  env: Record<string, string | undefined> = process.env
): Error {
  const choice = chooseTestDatabase(env)
  return choice.ok ? testDatabaseFailure(choice, error) : new Error(choice.message)
}
