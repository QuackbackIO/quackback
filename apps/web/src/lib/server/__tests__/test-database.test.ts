/**
 * Which database the database tests use. Everything here is pure: no test in
 * this file opens a connection, and every address in it is on a closed port.
 */
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import postgres from 'postgres'
import {
  chooseTestDatabase,
  howToSetTestDatabase,
  isLinkedWorktree,
  maskDatabaseUrl,
  NO_DATABASE_HOST,
  NO_TEST_DATABASE_URL,
  requireTestDatabase,
  requireTestDatabaseUrl,
  testDatabaseEnv,
  testDatabaseFailure,
  testDatabaseUnusable,
  testDatabaseUrlFromDotenv,
  testRunEnvironment,
  type TestDatabaseProblem,
} from './test-database'

// Stand-ins. Port 9 is closed, and nothing in this file connects anyway.
const SECRET = 'hunter2-S3cret'
const TEST_URL = `postgresql://postgres:${SECRET}@127.0.0.1:9/quackback_test`
const DEV_URL = `postgresql://postgres:${SECRET}@127.0.0.1:9/quackback`

function refused(env: Record<string, string | undefined>): {
  problem: TestDatabaseProblem
  message: string
} {
  const choice = chooseTestDatabase(env)
  if (choice.ok) throw new Error(`expected a refusal, got ${choice.display}`)
  return choice
}

function chosen(env: Record<string, string | undefined>) {
  const choice = chooseTestDatabase(env)
  if (!choice.ok) throw new Error(`expected a choice, got: ${choice.message}`)
  return choice
}

/** Everything a test runner prints of an error: text, stack, own fields, causes. */
function printed(error: unknown): string {
  const seen: unknown[] = []
  const walk = (value: unknown): string => {
    if (value == null || seen.includes(value)) return ''
    seen.push(value)
    if (typeof value !== 'object') return String(value)
    const e = value as Record<string, unknown>
    const own = Object.getOwnPropertyNames(e).map((key) => walk(e[key]))
    return [String(value), ...own].join('\n')
  }
  return walk(error)
}

describe('choosing the test database', () => {
  it('uses TEST_DATABASE_URL', () => {
    const choice = chosen({ TEST_DATABASE_URL: TEST_URL })
    expect(choice.url).toBe(TEST_URL)
    expect(choice.database).toBe('quackback_test')
    expect(choice.display).toBe('postgresql://postgres:***@127.0.0.1:9/quackback_test')
  })

  it('trims whitespace around the value', () => {
    expect(chosen({ TEST_DATABASE_URL: `  ${TEST_URL}\n` }).url).toBe(TEST_URL)
  })

  it.each([
    'quackback_test',
    'quackback_test_my_feature',
    'quackback_test_2',
    'test',
    'qb-test',
    'QUACKBACK_TEST',
    'test_quackback',
  ])('accepts the test database name %s', (name) => {
    const url = `postgres://postgres:${SECRET}@127.0.0.1:9/${name}`
    expect(chosen({ TEST_DATABASE_URL: url }).database).toBe(name)
  })

  it('keeps the query string and derives the admin database on the same server', () => {
    const choice = chosen({ TEST_DATABASE_URL: `${TEST_URL}?sslmode=disable` })
    expect(choice.url).toBe(`${TEST_URL}?sslmode=disable`)
    expect(choice.adminUrl).toBe(
      `postgresql://postgres:${SECRET}@127.0.0.1:9/postgres?sslmode=disable`
    )
    expect(choice.display).not.toContain('sslmode')
  })

  describe('when it is not set', () => {
    it('refuses, and says how to set it', () => {
      const choice = chooseTestDatabase({}, { linkedWorktree: false })
      if (choice.ok) throw new Error('expected a refusal')
      expect(choice.problem).toBe('unset')
      expect(choice.message).toContain('TEST_DATABASE_URL is not set')
      expect(choice.message).toContain('`bun run setup` creates one')
      expect(choice.message).toContain('bun run db:migrate')
    })

    it('points a linked git worktree at its bootstrap, never at setup', () => {
      // In a linked worktree `bun run setup` would migrate the development
      // database, so no refusal may send anyone there.
      for (const env of [
        {},
        { TEST_DATABASE_URL: '' },
        { TEST_DATABASE_URL: DEV_URL },
        { TEST_DATABASE_URL: 'nonsense' },
        { TEST_DATABASE_URL: `${TEST_URL}?host=elsewhere` },
      ]) {
        const choice = chooseTestDatabase(env, { linkedWorktree: true })
        if (choice.ok) throw new Error('expected a refusal')
        expect(choice.message).toContain('`bun run worktree:bootstrap` creates one')
        expect(choice.message).toContain('do not run `bun run setup`')
        expect(choice.message.replace('do not run `bun run setup`', '')).not.toContain(
          'bun run setup'
        )
      }
      expect(howToSetTestDatabase(false)).not.toContain('worktree')
    })

    it('names no server in its instructions', () => {
      for (const linked of [true, false]) {
        expect(howToSetTestDatabase(linked)).not.toMatch(/localhost|127\.0\.0\.1|:\d{2,5}\//)
      }
    })

    it('does not let DATABASE_URL stand in, even when it names a test database', () => {
      expect(refused({ DATABASE_URL: DEV_URL }).problem).toBe('unset')
      const { problem, message } = refused({ DATABASE_URL: TEST_URL })
      expect(problem).toBe('unset')
      expect(message).toContain('DATABASE_URL is set, but tests never use it')
      expect(message).not.toContain(SECRET)
    })
  })

  describe('when it is empty', () => {
    it.each([
      ['an empty string', ''],
      ['spaces', '   '],
      ['a tab and a newline', '\t\n'],
    ])('refuses %s', (_label, value) => {
      const { problem, message } = refused({ TEST_DATABASE_URL: value, DATABASE_URL: DEV_URL })
      expect(problem).toBe('empty')
      expect(message).toContain('set but empty')
    })

    it('is what `export DATABASE_URL=x TEST_DATABASE_URL=$DATABASE_URL` on one line gives', () => {
      // The shell expands $DATABASE_URL before the assignment beside it runs.
      const env = { DATABASE_URL: DEV_URL, TEST_DATABASE_URL: '' }
      expect(refused(env).problem).toBe('empty')
      expect(testDatabaseEnv(env).DATABASE_URL).toBe(NO_TEST_DATABASE_URL)
    })
  })

  describe('when both variables are set', () => {
    it('uses TEST_DATABASE_URL and ignores a different DATABASE_URL', () => {
      const env = { DATABASE_URL: DEV_URL, TEST_DATABASE_URL: TEST_URL }
      expect(chosen(env).url).toBe(TEST_URL)
      expect(testDatabaseEnv(env).DATABASE_URL).toBe(TEST_URL)
    })

    it('refuses a non-test TEST_DATABASE_URL even when DATABASE_URL is a test database', () => {
      const env = { DATABASE_URL: TEST_URL, TEST_DATABASE_URL: DEV_URL }
      expect(refused(env).problem).toBe('not-a-test-database')
      expect(testDatabaseEnv(env).DATABASE_URL).toBe(NO_TEST_DATABASE_URL)
    })
  })

  describe('a database whose name is not a test database', () => {
    it.each([
      'quackback',
      'postgres',
      'quackback_dev',
      'latest',
      'contest',
      'quackbacktest',
      'quackback_testing',
      'attest_db',
      'protest',
      'tester',
    ])('refuses %s', (name) => {
      const url = `postgresql://postgres:${SECRET}@127.0.0.1:9/${name}`
      const { problem, message } = refused({ TEST_DATABASE_URL: url })
      expect(problem).toBe('not-a-test-database')
      expect(message).toContain(`postgresql://postgres:***@127.0.0.1:9/${name}`)
      expect(message).toContain('not a test database')
    })

    it.each([
      ['the user', `postgresql://test:${SECRET}@127.0.0.1:9/quackback`],
      ['the user, with a test-like name', `postgresql://quackback_test:${SECRET}@127.0.0.1:9/app`],
      ['the password', 'postgresql://postgres:quackback_test@127.0.0.1:9/quackback'],
      ['the host', `postgresql://postgres:${SECRET}@test.invalid:9/quackback`],
      ['the host, with a test-like name', `postgresql://u:${SECRET}@quackback_test:9/quackback`],
      [
        'the query string',
        `postgresql://postgres:${SECRET}@127.0.0.1:9/quackback?application_name=quackback_test`,
      ],
      ['a query key', `postgresql://postgres:${SECRET}@127.0.0.1:9/quackback?test=1`],
      ['a fragment', `postgresql://postgres:${SECRET}@127.0.0.1:9/quackback#quackback_test`],
      ['a second path part', `postgresql://postgres:${SECRET}@127.0.0.1:9/quackback/test`],
      ['a first path part', `postgresql://postgres:${SECRET}@127.0.0.1:9/test/quackback`],
    ])('refuses "test" that is only in %s', (_label, url) => {
      expect(refused({ TEST_DATABASE_URL: url }).problem).toBe('not-a-test-database')
    })
  })

  describe('a URL that would connect somewhere other than it says', () => {
    it.each(['host', 'port', 'database', 'db', 'dbname', 'user', 'username'])(
      'refuses a "%s" query parameter',
      (name) => {
        const { problem, message } = refused({ TEST_DATABASE_URL: `${TEST_URL}?${name}=quackback` })
        expect(problem).toBe('redirected')
        expect(message).toContain(`"${name}" query parameter`)
      }
    )

    it('refuses several hosts', () => {
      const url = `postgresql://postgres:${SECRET}@127.0.0.1:9,127.0.0.1:1/quackback_test`
      expect(refused({ TEST_DATABASE_URL: url }).problem).toBe('redirected')
    })

    it.each([
      ['no path', `postgresql://postgres:${SECRET}@127.0.0.1:9`],
      ['an empty path', `postgresql://postgres:${SECRET}@127.0.0.1:9/`],
      ['only a query string', `postgresql://postgres:${SECRET}@127.0.0.1:9?sslmode=disable`],
    ])('refuses %s, where the driver would pick the database itself', (_label, url) => {
      expect(refused({ TEST_DATABASE_URL: url }).problem).toBe('no-database-name')
    })
  })

  describe('a malformed URL', () => {
    const malformed: [string, string][] = [
      ['a bare word', 'quackback_test'],
      ['no scheme', `postgres:${SECRET}@127.0.0.1:9/quackback_test`],
      ['another scheme', `mysql://postgres:${SECRET}@127.0.0.1:9/quackback_test`],
      ['an http URL', `http://postgres:${SECRET}@127.0.0.1:9/quackback_test`],
      ['a scheme and nothing else', 'postgresql://'],
      ['no host', `postgresql:///quackback_test`],
      ['credentials but no host', `postgresql://postgres:${SECRET}@/quackback_test`],
      ['a port but no host', `postgresql://postgres:${SECRET}@:9/quackback_test`],
      ['a space inside', `postgresql://postgres:${SECRET}@127.0.0.1:9/quackback_test extra`],
      ['two values on one line', `${TEST_URL} ${DEV_URL}`],
      [
        'a raw slash in the password',
        `postgresql://postgres:hunter2/${SECRET}@127.0.0.1:9/quackback_test`,
      ],
      [
        'a raw question mark in the password',
        `postgresql://postgres:hunter2?${SECRET}@127.0.0.1:9/quackback_test`,
      ],
      ['a shell variable left unexpanded', '$DATABASE_URL'],
    ]

    it.each(malformed)('refuses %s', (_label, value) => {
      const { problem, message } = refused({ TEST_DATABASE_URL: value })
      expect(problem).toBe('malformed')
      // None of the value is echoed: a password can sit anywhere in it.
      expect(message).not.toContain(SECRET)
      expect(message).not.toContain('hunter2')
    })
  })
})

describe('what the vitest configs hand their workers', () => {
  it('is the test database, and its own server for tests that create databases', () => {
    expect(testDatabaseEnv({ TEST_DATABASE_URL: `  ${TEST_URL} ` })).toEqual({
      TEST_DATABASE_URL: TEST_URL,
      PGHOST: '127.0.0.1:1',
      DATABASE_URL: TEST_URL,
      DRIFT_CHECK_DATABASE_URL: `postgresql://postgres:${SECRET}@127.0.0.1:9/postgres`,
    })
  })

  it.each([
    ['unset', {}],
    ['unset, with DATABASE_URL naming the development database', { DATABASE_URL: DEV_URL }],
    ['unset, with DATABASE_URL naming a test database', { DATABASE_URL: TEST_URL }],
    ['empty', { TEST_DATABASE_URL: '', DATABASE_URL: DEV_URL }],
    ['not a test database', { TEST_DATABASE_URL: DEV_URL, DATABASE_URL: DEV_URL }],
    ['malformed', { TEST_DATABASE_URL: 'nonsense', DATABASE_URL: DEV_URL }],
  ])('is a closed port, never the inherited DATABASE_URL, when it is %s', (_label, env) => {
    const handed = testDatabaseEnv(env)
    expect(handed).not.toHaveProperty('TEST_DATABASE_URL')
    expect(handed.DATABASE_URL).toBe(NO_TEST_DATABASE_URL)
    expect(handed.DRIFT_CHECK_DATABASE_URL).toBe(NO_TEST_DATABASE_URL)
    expect(new URL(NO_TEST_DATABASE_URL).port).toBe('1')
    expect(new URL(NO_TEST_DATABASE_URL).hostname).toBe('127.0.0.1')
  })

  it('keeps a DRIFT_CHECK_DATABASE_URL set by hand', () => {
    const admin = 'postgresql://postgres:x@127.0.0.1:9/postgres'
    expect(
      testDatabaseEnv({ TEST_DATABASE_URL: TEST_URL, DRIFT_CHECK_DATABASE_URL: admin })
        .DRIFT_CHECK_DATABASE_URL
    ).toBe(admin)
    expect(
      testDatabaseEnv({ TEST_DATABASE_URL: TEST_URL, DRIFT_CHECK_DATABASE_URL: '  ' })
        .DRIFT_CHECK_DATABASE_URL
    ).toBe(`postgresql://postgres:${SECRET}@127.0.0.1:9/postgres`)
  })
})

describe('reading TEST_DATABASE_URL from the checkout .env', () => {
  const dotenv = [
    '# comment',
    `DATABASE_URL=${DEV_URL}`,
    `TEST_DATABASE_URL=${TEST_URL}`,
    'SECRET_KEY=abc',
  ].join('\n')
  const read = (text: string) => (file: string) => {
    expect(file).toBe(path.join('/repo', '.env'))
    return text
  }
  const missing = () => {
    throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
  }

  it('takes the variable from .env when the process has none', () => {
    const { env, fromDotenv } = testRunEnvironment('/repo', {}, read(dotenv))
    expect(fromDotenv).toBe(true)
    expect(env.TEST_DATABASE_URL).toBe(TEST_URL)
    expect(chosen(env).url).toBe(TEST_URL)
  })

  it('takes nothing else from .env: its DATABASE_URL never reaches a test', () => {
    const { env } = testRunEnvironment('/repo', {}, read(dotenv))
    expect(env.DATABASE_URL).toBeUndefined()
    expect(Object.keys(env)).toEqual(['TEST_DATABASE_URL'])
    const withoutTestLine = testRunEnvironment('/repo', {}, read(`DATABASE_URL=${DEV_URL}\n`))
    expect(withoutTestLine.fromDotenv).toBe(false)
    expect(refused(withoutTestLine.env).problem).toBe('unset')
    expect(testDatabaseEnv(withoutTestLine.env).DATABASE_URL).toBe(NO_TEST_DATABASE_URL)
  })

  it('lets the process environment win', () => {
    const other = `postgresql://postgres:${SECRET}@127.0.0.1:9/quackback_test_other`
    const { env, fromDotenv } = testRunEnvironment('/repo', { TEST_DATABASE_URL: other }, missing)
    expect(fromDotenv).toBe(false)
    expect(chosen(env).url).toBe(other)
    expect(testRunEnvironment('/repo', { TEST_DATABASE_URL: other }, read(dotenv)).env).toEqual({
      TEST_DATABASE_URL: other,
    })
  })

  it('does not paper over an empty variable with the .env value', () => {
    // An empty value is the one-line export mistake. It is reported, not replaced.
    const { env, fromDotenv } = testRunEnvironment('/repo', { TEST_DATABASE_URL: '' }, read(dotenv))
    expect(fromDotenv).toBe(false)
    expect(refused(env).problem).toBe('empty')
  })

  it('still refuses a .env value that is not a test database', () => {
    const { env } = testRunEnvironment('/repo', {}, read(`TEST_DATABASE_URL=${DEV_URL}\n`))
    expect(refused(env).problem).toBe('not-a-test-database')
    expect(testDatabaseEnv(env).DATABASE_URL).toBe(NO_TEST_DATABASE_URL)
  })

  it('is unset when there is no .env, or no usable line in it', () => {
    expect(testRunEnvironment('/repo', {}, missing)).toEqual({ env: {}, fromDotenv: false })
    for (const text of [
      '',
      'TEST_DATABASE_URL=',
      'TEST_DATABASE_URL=   ',
      '# TEST_DATABASE_URL=x',
    ]) {
      expect(testRunEnvironment('/repo', {}, read(text)).fromDotenv, text).toBe(false)
    }
  })

  it.each([
    [`TEST_DATABASE_URL=${TEST_URL}`, TEST_URL],
    [`TEST_DATABASE_URL="${TEST_URL}"`, TEST_URL],
    [`TEST_DATABASE_URL='${TEST_URL}'`, TEST_URL],
    [`export TEST_DATABASE_URL=${TEST_URL}`, TEST_URL],
    [`  TEST_DATABASE_URL = ${TEST_URL}  `, TEST_URL],
    [`TEST_DATABASE_URL=first\r\nTEST_DATABASE_URL=${TEST_URL}\r\n`, TEST_URL],
    [`MY_TEST_DATABASE_URL=${TEST_URL}`, undefined],
    [`TEST_DATABASE_URL_OLD=${TEST_URL}`, undefined],
    [`#TEST_DATABASE_URL=${TEST_URL}`, undefined],
    [`TEST_DATABASE_URL=${TEST_URL} # the test database`, TEST_URL],
    [`TEST_DATABASE_URL="${TEST_URL}" # the test database`, TEST_URL],
    [`export TEST_DATABASE_URL='${TEST_URL}'`, TEST_URL],
    [
      `TEST_DATABASE_URL=postgresql://u:a#b@h:1/quackback_test`,
      'postgresql://u:a#b@h:1/quackback_test',
    ],
    [`export TEST_DATABASE_URL=`, undefined],
  ])('reads the line %s', (text, expected) => {
    expect(testDatabaseUrlFromDotenv(text)).toBe(expected)
  })
})

describe('a connection opened with no URL at all', () => {
  // A test that mocks the config and still reaches the real `db` hands the
  // driver no URL. The driver then reads PGHOST and friends, and without them
  // connects to localhost:5432 as the OS user.
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  /** Where the driver would connect. Building the client opens nothing. */
  function target(url?: string) {
    const client = url === undefined ? postgres() : postgres(url)
    const { host, port, database } = client.options
    return { host, port, database }
  }

  it.each([
    ['a database was chosen', { TEST_DATABASE_URL: TEST_URL }],
    ['none was chosen', {}],
    ['the choice was refused', { TEST_DATABASE_URL: DEV_URL }],
  ])('is handed a closed port when %s', (_label, env) => {
    expect(testDatabaseEnv(env).PGHOST).toBe(NO_DATABASE_HOST)
    expect(NO_DATABASE_HOST).toBe('127.0.0.1:1')
  })

  it('sends the driver to that closed port, whatever PGPORT and PGDATABASE say', () => {
    vi.stubEnv('PGHOST', testDatabaseEnv({}).PGHOST)
    vi.stubEnv('PGPORT', '5432')
    vi.stubEnv('PGDATABASE', 'quackback')
    vi.stubEnv('PGUSER', 'postgres')
    expect(target()).toMatchObject({ host: ['127.0.0.1'], port: [1] })
    expect(target('')).toMatchObject({ host: ['127.0.0.1'], port: [1] })
  })

  it('would reach localhost:5432 without it', () => {
    // The driver's own default, which is what the stand-in replaces.
    vi.stubEnv('PGHOST', undefined)
    vi.stubEnv('PGPORT', undefined)
    expect(target()).toMatchObject({ host: ['localhost'], port: [5432] })
  })

  it('leaves a URL that names its host alone, with or without a port', () => {
    vi.stubEnv('PGHOST', NO_DATABASE_HOST)
    vi.stubEnv('PGPORT', undefined)
    expect(target(TEST_URL)).toEqual({ host: ['127.0.0.1'], port: [9], database: 'quackback_test' })
    expect(target('postgresql://u:p@db.invalid/quackback_test')).toEqual({
      host: ['db.invalid'],
      port: [5432],
      database: 'quackback_test',
    })
  })

  it('is what this worker itself was started with', () => {
    expect(process.env.PGHOST).toBe(NO_DATABASE_HOST)
  })
})

describe('the vitest configs', () => {
  // Each config computes its workers' environment when it is loaded, so each
  // case loads it afresh under a stubbed environment. An empty variable is
  // used for "no database": it is refused without the checkout's .env being
  // read, so the result is the same on every machine.
  const configs = [
    ['the root config', '../../../../../../vitest.config.ts', true],
    ['the app config', '../../../../vitest.config.ts', true],
    ['the evals config', '../../../../evals/vitest.config.ts', false],
  ] as const

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  async function load(file: string) {
    vi.resetModules()
    const loaded = (await import(/* @vite-ignore */ new URL(file, import.meta.url).href)) as {
      default: { test?: { env?: Record<string, string>; globalSetup?: string | string[] } }
    }
    return loaded.default.test ?? {}
  }

  it.each(configs)('%s hands its workers the chosen test database', async (_label, file) => {
    const other = `postgresql://postgres:${SECRET}@127.0.0.1:9/quackback_test_wiring`
    vi.stubEnv('TEST_DATABASE_URL', other)
    vi.stubEnv('DATABASE_URL', DEV_URL)
    vi.stubEnv('DRIFT_CHECK_DATABASE_URL', undefined)
    const { env } = await load(file)
    expect(env?.TEST_DATABASE_URL).toBe(other)
    expect(env?.DATABASE_URL).toBe(other)
    expect(env?.DRIFT_CHECK_DATABASE_URL).toBe(
      `postgresql://postgres:${SECRET}@127.0.0.1:9/postgres`
    )
    expect(env?.PGHOST).toBe(NO_DATABASE_HOST)
  })

  it.each(configs)(
    '%s hands its workers a closed port, not the shell DATABASE_URL, when none is chosen',
    async (_label, file) => {
      vi.stubEnv('TEST_DATABASE_URL', '')
      vi.stubEnv('DATABASE_URL', DEV_URL)
      vi.stubEnv('DRIFT_CHECK_DATABASE_URL', undefined)
      const { env } = await load(file)
      expect(env?.DATABASE_URL).toBe(NO_TEST_DATABASE_URL)
      expect(env?.DRIFT_CHECK_DATABASE_URL).toBe(NO_TEST_DATABASE_URL)
      expect(env?.PGHOST).toBe(NO_DATABASE_HOST)
    }
  )

  it.each(configs.filter(([, , preflight]) => preflight))(
    '%s checks the test database before any file runs',
    async (_label, file) => {
      const { globalSetup } = await load(file)
      const preflight = path.resolve(__dirname, 'test-database-preflight.ts')
      expect([globalSetup].flat()).toContain(preflight)
    }
  )
})

describe('telling a linked git worktree from the main checkout', () => {
  const made: string[] = []
  function checkout(): string {
    const dir = mkdtempSync(path.join(tmpdir(), 'test-database-checkout-'))
    made.push(dir)
    return dir
  }

  afterEach(() => {
    for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true })
  })

  it('is a linked worktree when .git is a file', () => {
    const dir = checkout()
    writeFileSync(path.join(dir, '.git'), 'gitdir: /somewhere/.git/worktrees/name\n')
    expect(isLinkedWorktree(dir)).toBe(true)
  })

  it('is the main checkout when .git is a directory', () => {
    const dir = checkout()
    mkdirSync(path.join(dir, '.git'))
    expect(isLinkedWorktree(dir)).toBe(false)
  })

  it('is not one when there is no .git at all', () => {
    expect(isLinkedWorktree(checkout())).toBe(false)
  })

  it('reads this checkout the way git does', () => {
    const repoRoot = path.resolve(__dirname, '../../../../../..')
    const setup = readFileSync(path.join(repoRoot, 'scripts/setup.sh'), 'utf8')
    // The setup script makes the same distinction, and refuses a worktree.
    expect(setup).toContain('git rev-parse --path-format=absolute --git-common-dir')
    expect(setup).toContain('bun run worktree:bootstrap')
    expect(setup.indexOf('linked git worktree')).toBeLessThan(setup.indexOf('cp .env.example .env'))
  })
})

describe('requiring the test database', () => {
  it('returns the choice, or its URL', () => {
    expect(requireTestDatabase({ TEST_DATABASE_URL: TEST_URL }).url).toBe(TEST_URL)
    expect(requireTestDatabaseUrl({ TEST_DATABASE_URL: TEST_URL })).toBe(TEST_URL)
  })

  it('throws the refusal', () => {
    expect(() => requireTestDatabaseUrl({ DATABASE_URL: DEV_URL })).toThrow(
      'TEST_DATABASE_URL is not set'
    )
    expect(() => requireTestDatabase({ TEST_DATABASE_URL: DEV_URL })).toThrow('not a test database')
  })
})

describe('masking', () => {
  it.each([
    [TEST_URL, 'postgresql://postgres:***@127.0.0.1:9/quackback_test'],
    ['postgres://u:p@db.internal/quackback_test', 'postgres://u:***@db.internal/quackback_test'],
    ['postgresql://u@db.internal/quackback_test', 'postgresql://u@db.internal/quackback_test'],
    ['postgresql://db.internal:5/quackback_test', 'postgresql://db.internal:5/quackback_test'],
    [
      `postgresql://u:${SECRET}@h/quackback_test?password=${SECRET}&sslpassword=${SECRET}`,
      'postgresql://u:***@h/quackback_test',
    ],
    [`postgresql://u:p%40ss%2Fw@h:1/quackback_test`, 'postgresql://u:***@h:1/quackback_test'],
    [`postgresql://u:a@b@h:1/quackback_test`, 'postgresql://u:***@h:1/quackback_test'],
    [`postgresql://u:a#b@h:1/quackback_test`, 'postgresql://u:***@h:1/quackback_test'],
    [`postgresql://u::::@h:1/quackback_test`, 'postgresql://u:***@h:1/quackback_test'],
  ])('prints %s without its password', (url, expected) => {
    expect(maskDatabaseUrl(url)).toBe(expected)
  })

  it.each([
    'nonsense',
    `${SECRET}`,
    `postgres:${SECRET}@h/quackback_test`,
    `postgresql://u:hunter2/${SECRET}@h/quackback_test`,
    `postgresql://u:${SECRET}@h/quackback_test and more`,
  ])('prints nothing of a value it cannot read', (value) => {
    expect(maskDatabaseUrl(value)).toBe('(hidden: not a postgres:// URL)')
  })

  it('hides a URL part that is not an ordinary name', () => {
    const masked = maskDatabaseUrl(`postgresql://u:${SECRET}@h/quack%20back`)
    expect(masked).toBe('postgresql://u:***@h/(hidden)')
  })

  it('keeps the password out of every refusal', () => {
    const urls = [
      TEST_URL,
      DEV_URL,
      `postgresql://postgres:${SECRET}@127.0.0.1:9`,
      `postgresql://postgres:${SECRET}@127.0.0.1:9/`,
      `postgresql://postgres:${SECRET}@127.0.0.1:9/quackback_test?host=elsewhere`,
      `postgresql://postgres:${SECRET}@127.0.0.1:9/quackback_test?password=${SECRET}`,
      `postgresql://postgres:${SECRET}@127.0.0.1:9,127.0.0.1:1/quackback_test`,
      `postgresql://postgres:${SECRET}@/quackback_test`,
      `postgresql://postgres:x/${SECRET}@127.0.0.1:9/quackback_test`,
      `postgresql://postgres:x?${SECRET}@127.0.0.1:9/quackback_test`,
      `postgres:${SECRET}@127.0.0.1:9/quackback_test`,
      `${SECRET}`,
      ` ${TEST_URL} ${SECRET}`,
    ]
    for (const url of urls) {
      for (const env of [
        { TEST_DATABASE_URL: url },
        { DATABASE_URL: url },
        { TEST_DATABASE_URL: '', DATABASE_URL: url },
        { TEST_DATABASE_URL: url, DATABASE_URL: url },
      ]) {
        const choice = chooseTestDatabase(env)
        expect(choice.ok ? choice.display : choice.message, url).not.toContain(SECRET)
        expect(printed(testDatabaseUnusable(new Error('boom'), env)), url).not.toContain(SECRET)
      }
    }
  })
})

describe('the error for a test database that cannot be used', () => {
  const choice = chosen({ TEST_DATABASE_URL: TEST_URL })

  it('names the database with the password masked, and says how to fix it', () => {
    const error = testDatabaseFailure(choice, new Error('connect ECONNREFUSED 127.0.0.1:9'))
    expect(error.message).toContain(
      'The test database postgresql://postgres:***@127.0.0.1:9/quackback_test cannot be used'
    )
    expect(error.message).toContain('ECONNREFUSED')
    expect(error.message).toContain('No other database was tried')
    expect(error.message).toContain('DATABASE_URL="$TEST_DATABASE_URL" bun run db:migrate')
    expect(printed(error)).not.toContain(SECRET)
  })

  it('reads the reason through the wrappers the ORM and the driver add', () => {
    const refusedConnection = Object.assign(
      new AggregateError([new Error('connect ECONNREFUSED 127.0.0.1:9')], ''),
      {
        code: 'ECONNREFUSED',
      }
    )
    const wrapped = new Error('Failed query: select 1\nparams: ', { cause: refusedConnection })
    const message = testDatabaseFailure(choice, wrapped).message
    expect(message).toContain('Failed query: select 1')
    expect(message).toContain('ECONNREFUSED')
    expect(message).not.toContain('params:')

    const missingTable = Object.assign(new Error('relation "posts" does not exist'), {
      code: '42P01',
    })
    expect(testDatabaseFailure(choice, missingTable).message).toContain(
      '42P01 relation "posts" does not exist'
    )
  })

  it('masks the URL when the underlying error quotes it, and attaches no cause', () => {
    const leaky = Object.assign(new Error(`could not reach ${TEST_URL}`), {
      input: TEST_URL,
      cause: new Error(`inner ${TEST_URL}`),
    })
    const error = testDatabaseFailure(choice, leaky)
    expect(error.cause).toBeUndefined()
    expect(printed(error)).not.toContain(SECRET)
    expect(error.message).toContain('could not reach postgresql://postgres:***@127.0.0.1:9')
  })

  it('accepts a plain string reason and an unknown value', () => {
    expect(testDatabaseFailure(choice, 'no migration has been applied').message).toContain(
      'cannot be used: no migration has been applied.'
    )
    expect(testDatabaseFailure(choice, undefined).message).toContain('unknown error')
  })

  it('for a suite with its own connection, says no database was chosen when that is why', () => {
    const lost = new Error('connect ECONNREFUSED 127.0.0.1:1')
    expect(testDatabaseUnusable(lost, {}).message).toContain('TEST_DATABASE_URL is not set')
    expect(testDatabaseUnusable(lost, { TEST_DATABASE_URL: DEV_URL }).message).toContain(
      'not a test database'
    )
    const usable = testDatabaseUnusable(lost, { TEST_DATABASE_URL: TEST_URL })
    expect(usable.message).toContain('cannot be used')
    expect(printed(usable)).not.toContain(SECRET)
  })
})

describe('test sources', () => {
  const repoRoot = path.resolve(__dirname, '../../../../../..')
  const roots = ['apps/web/src', 'apps/web/evals', 'packages/db/src', 'packages/db/scripts']
  const TEST_SOURCE = /(__tests__|\.test\.|\.eval\.|harness|fixture)/
  // This module and its own tests are the only readers of the variable.
  const OWN = /__tests__[/\\]test-database(-preflight)?(\.db)?(\.test)?\.ts$/

  function sources(dir: string, found: string[] = []): string[] {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) sources(full, found)
      else if (/\.(ts|tsx)$/.test(entry.name) && TEST_SOURCE.test(full)) found.push(full)
    }
    return found
  }

  const files = roots
    .flatMap((root) => sources(path.join(repoRoot, root)))
    .filter((f) => !OWN.test(f))

  it('never name a database server of their own', () => {
    expect(files.length).toBeGreaterThan(500)
    // A connection string with a password and a real port. Ports 1 and 9 are
    // closed and are how a test names a server that must not answer.
    const OWN_SERVER =
      /postgres(?:ql)?:\/\/[^\s'"`@/]+:[^\s'"`@/]+@(?:localhost|127\.0\.0\.1)(?::(?![19]\/)\d+)?\//
    const offenders = files.filter((file) => OWN_SERVER.test(readFileSync(file, 'utf8')))
    expect(offenders.map((f) => path.relative(repoRoot, f))).toEqual([])
  })

  it('never read TEST_DATABASE_URL themselves', () => {
    const offenders = files.filter((file) =>
      /process\.env(?:\.TEST_DATABASE_URL|\[['"]TEST_DATABASE_URL['"]\])/.test(
        readFileSync(file, 'utf8')
      )
    )
    expect(offenders.map((f) => path.relative(repoRoot, f))).toEqual([])
  })
})
