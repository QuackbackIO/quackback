// Exercise the packed client through the real Bun server and PostgreSQL.
// Never seed, migrate, or drop TEST_DATABASE_URL itself. Only administer
// random databases created by this process on the local test server.
import assert from 'node:assert/strict'
import { randomBytes, createHash } from 'node:crypto'
import { execFile, spawn } from 'node:child_process'
import { once } from 'node:events'
import { mailSink } from './mail-sink.mjs'
import { createServer } from 'node:net'
import { join, resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'
import postgres from 'postgres'
import { archiveStore } from './archive-store.mjs'
import { previousSchema, upgradeWorkspace } from './upgrade.mjs'

const directory = dirname(fileURLToPath(import.meta.url))
const web = resolve(directory, '../..')
const packages = resolve(web, '../../packages')
const serverFile = resolve(process.env.CLI_QA_SERVER || join(web, '.output/server/index.mjs'))
const execute = promisify(execFile)
const preload = ['--no-env-file', '--preload', join(directory, 'offline.mjs')]
const hash = (input) => createHash('sha256').update(input).digest('hex')

export function safeDiagnostic(error) {
  return String(error.message || error)
    .replace(/qb_[a-z0-9_-]{12,}/gi, '[redacted]')
    .replace(/postgres(?:ql)?:\/\/\S+/gi, '[database]')
    .slice(0, 400)
}

// Keep the origin reserved while seeding and upgrading a workspace. A parallel
// runner could otherwise claim the same port before this app even starts.
async function reservePort() {
  const probe = createServer((socket) => socket.destroy()).listen(0, '127.0.0.1')
  await once(probe, 'listening')
  return probe
}

async function releasePort(probe) {
  if (probe?.listening) await new Promise((done) => probe.close(done))
}

async function stop(child) {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return
  const exited = once(child, 'exit')
  const timer = setTimeout(() => child.kill('SIGKILL'), 5000)
  child.kill('SIGTERM')
  try {
    await exited
  } finally {
    clearTimeout(timer)
  }
}

async function serve(appEnv, origin, signal) {
  const savedSite = appEnv.QB_CLI_SITE_FIXTURE
    ? ['--preload', join(directory, 'site-pages.mjs')]
    : []
  // Cloud scenarios use the real route handlers and a local workspace scope.
  // No provider, tenancy registry, real card or external network is involved.
  const billing = !!appEnv.QB_CLI_BILLING_FIXTURE
  const tracker =
    appEnv.QB_CLI_TRACKER_FIXTURE === 'local'
      ? ['--preload', join(directory, 'tracker-fixture.mjs')]
      : []
  const services = appEnv.QB_CLI_SERVICE_FIXTURE
    ? ['--preload', join(directory, 'stress/services.mjs')]
    : []
  const child = spawn(
    'bun',
    [
      ...preload,
      ...savedSite,
      ...tracker,
      ...services,
      billing ? join(directory, 'billing-server.mjs') : serverFile,
    ],
    {
      cwd: billing ? web : dirname(serverFile),
      env: appEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
    }
  )
  let log = ''
  const drain = (chunk) => {
    log = (log + chunk.toString()).slice(-16000)
  }
  child.stdout.on('data', drain)
  child.stderr.on('data', drain)
  child.on('error', drain)
  try {
    for (let n = 0; n < 100 && child.exitCode === null; n++) {
      signal.throwIfAborted()
      const response = await fetch(origin + '/api/v1/me', {
        redirect: 'manual',
        signal: AbortSignal.timeout(1800),
      }).catch(() => null)
      await response?.body?.cancel()
      if (response?.status === 401) return () => stop(child)
      if (response && response.status !== 503)
        throw Error('Expected 401 before login. Received ' + response.status)
      await delay(160)
    }
    throw Error('Local API did not start. ' + log.slice(-450))
  } catch (err) {
    await stop(child)
    throw err
  }
}

export async function installCli(dir, env, packed) {
  if (!packed) {
    console.log('Building and verifying the CLI package…')
    await execute('bun', ['--no-env-file', 'run', 'cli:pack'], {
      cwd: resolve(web, '../..'),
      env,
      timeout: 90000,
    })
  }
  const source = join(packages, 'cli')
  const { version } = JSON.parse(await readFile(join(source, 'package.json'), 'utf8'))
  const tarball = join(source, 'out', `quackback-cli-${version}.tgz`)
  let sha256
  try {
    sha256 = hash(await readFile(tarball))
    assert.equal((await readFile(tarball + '.sha256', 'utf8')).split(' ')[0], sha256)
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ERR_ASSERTION') {
      console.error(
        'Missing or inconsistent CLI package. Run bun run cli:pack from the repository root and try again.'
      )
    }
    throw error
  }
  const prefix = join(dir, 'packed')
  await execute(
    'npm',
    [
      'install',
      '--offline',
      '--no-update-notifier',
      '--ignore-scripts',
      '--no-audit',
      '--no-fund',
      '--cache',
      join(dir, 'npm'),
      '--prefix',
      prefix,
      tarball,
    ],
    { cwd: dir, env, timeout: 30000 }
  )
  const installed = join(prefix, 'node_modules/@quackback/cli')
  return {
    exe: join(installed, 'dist/quackback.js'),
    examples: join(installed, 'examples'),
    sha256,
    version,
  }
}

export async function runLab(run, signal, packed, upgrade = false) {
  if (!process.env.TEST_DATABASE_URL)
    throw Error('Set TEST_DATABASE_URL to a local PostgreSQL test database.')
  const base = new URL(process.env.TEST_DATABASE_URL)
  if (
    !['postgres:', 'postgresql:'].includes(base.protocol) ||
    !['localhost', '127.0.0.1', '[::1]'].includes(base.hostname) ||
    base.search ||
    base.hash ||
    !/^\/(?:[a-z0-9]+[_-])*test(?:[_-][a-z0-9]+)*$/i.test(base.pathname)
  )
    throw Error('Expected an explicit local test database URL without query parameters.')
  if (!(await stat(serverFile).catch(() => null))?.isFile())
    throw Error(
      'Build apps/web before the workspace tests or set CLI_QA_SERVER to its server entry.'
    )
  const admin = postgres(base.href, {
    max: 1,
    prepare: false,
    connect_timeout: 5,
    onnotice: () => {},
  })
  const dir = await mkdtemp(join(tmpdir(), 'quackback-cli-'))
  const env = { PATH: process.env.PATH, HOME: dir, USERPROFILE: dir, TMPDIR: dir, LANG: 'C.UTF-8' }
  const owned = new Set()
  const upgrades = []
  let schema
  const migrate = (url, folder) =>
    execute('bun', ['--no-env-file', join(packages, 'db/src/migrate.ts')], {
      cwd: dir,
      env: { ...env, DATABASE_URL: url, ...(folder ? { MIGRATIONS_FOLDER: folder } : {}) },
      timeout: 180000,
    })
  let workspaces = 0
  const prefix = 'qb_cli_test_' + randomBytes(6).toString('hex') + '_'
  const template = prefix + 'base'
  async function drop(name) {
    if (!owned.has(name))
      throw Error('Refusing to remove a database created outside this test run.')
    await admin`DROP DATABASE ${admin(name)}`
    owned.delete(name)
  }
  async function create(name, from) {
    signal.throwIfAborted()
    const db = prefix + name
    assert.match(db, /^qb_cli_test_[a-f0-9]{12}_[a-z]+$/)
    assert.notEqual('/' + db, base.pathname)
    await admin`CREATE DATABASE ${admin(db)} TEMPLATE ${admin(from)}`
    owned.add(db)
    const url = new URL(base.href)
    url.pathname = '/' + db
    return url.href
  }
  async function workspace(
    name,
    fn,
    { withModel = false, withServices = false, withMail = false, mailpitPort } = {}
  ) {
    const subdir = await mkdtemp(join(dir, name + '-'))
    const database = await create(name, template)
    const sql = postgres(database, { max: 1, prepare: false, onnotice: () => {} })
    let close, storage, smtp, model, reservation
    try {
      if (withModel) model = await (await import('./stress/chat.mjs')).chatFixture()
      if (['opexports', 'opassets'].includes(name)) storage = await archiveStore()
      if (
        withMail ||
        name === 'opmail' ||
        name === 'opmailtest' ||
        name === 'opguests' ||
        name === 'oplaunch'
      )
        smtp = await mailSink()
      reservation = await reservePort()
      const listen = String(reservation.address().port),
        origin = 'http://127.0.0.1:' + listen
      if (mailpitPort !== undefined) {
        assert.ok(
          Number.isInteger(mailpitPort) && mailpitPort > 1024 && mailpitPort <= 65535 && !smtp
        )
      }
      const app = {
        ...env,
        ...(mailpitPort
          ? {
              EMAIL_SMTP_HOST: '127.0.0.1',
              EMAIL_SMTP_PORT: String(mailpitPort),
              EMAIL_SMTP_SECURE: 'false',
              EMAIL_FROM: 'workspace@example.test',
            }
          : {}),
        ...storage?.env,
        ...smtp?.env,
        ...model?.env,
        PORT: listen,
        NITRO_PORT: listen,
        HOST: '127.0.0.1',
        NITRO_HOST: '127.0.0.1',
        NODE_ENV: 'production',
        DATABASE_URL: database,
        BASE_URL: origin,
        DB_POOL_MAX: '5',
        SECRET_KEY: randomBytes(40).toString('hex'),
        DISABLE_TELEMETRY: 'true',
        DISABLE_UPDATE_CHECK: 'true',
        QUACKBACK_ROLE: 'web',
      }
      if (name === 'opsetup') {
        // This is the migrated schema before any fixture accounts exist.
        const token = randomBytes(32).toString('hex')
        await releasePort(reservation)
        close = await serve({ ...app, SETUP_TOKEN: token }, origin, signal)
        workspaces++
        await fn({ name, dir: subdir, origin, sql, keys: {}, setupToken: token })
        return
      }
      // The archive also inserts 5,010 people and builds a multi-page ZIP before the first CLI call.
      const seedTimeout = name === 'archives' ? 180000 : 40000
      const seed = await execute('bun', [...preload, join(directory, 'seed.ts'), name], {
        cwd: web,
        timeout: seedTimeout,
        env: {
          ...app,
          HOME: subdir,
          ...(mailpitPort ? { QB_CLI_PAIRING_MAIL: 'loopback' } : {}),
          TEST_DATABASE_URL: database,
          QB_CLI_FIXTURE: 'created-by-runner',
        },
      }).catch((error) => {
        if (error.killed)
          throw Error(`Seeding ${name} exceeded the ${seedTimeout} ms fixture timeout.`)
        throw error
      })
      const line = seed.stdout.split('\n').find((l) => l.startsWith('CLI_TEST_FIXTURE '))
      if (!line) throw Error('No fixture data for ' + name)
      const fixture = JSON.parse(line.slice('CLI_TEST_FIXTURE '.length))
      if (schema) upgrades.push(await upgradeWorkspace(name, sql, schema, () => migrate(database)))
      const site = name.startsWith('site')
        ? { QB_CLI_SITE_FIXTURE: name, QB_CLI_SITE_LOG: join(subdir, 'site-paths.txt') }
        : {}
      const billing =
        !mailpitPort && name.startsWith('cloud')
          ? {
              QB_CLI_BILLING_FIXTURE: name,
              QB_CLI_BILLING_DIR: subdir,
              QUACKBACK_API_BILLING_CHANGES: 'true',
              QUACKBACK_CONTROL_PLANE_URL: 'https://billing.example.test',
            }
          : {}
      const tracker =
        name.startsWith('gateread') || name === 'opverified'
          ? { QB_CLI_TRACKER_FIXTURE: 'local' }
          : {}
      const services = withServices ? { QB_CLI_SERVICE_FIXTURE: name } : {}
      const start = () =>
        serve({ ...app, ...site, ...billing, ...tracker, ...services }, origin, signal)
      await releasePort(reservation)
      close = await start()
      // Simulate two separate application processes serving the same local workspace.
      // Always stop the previous listener before reusing its origin.
      async function restart() {
        await close()
        signal.throwIfAborted()
        close = await start()
      }
      workspaces++
      const exportTest = storage
        ? {
            damageArchive: storage.damage,
            stored: storage.stored,
            denyUpload: storage.denyUpload,
            async processArchive() {
              await execute(
                'bun',
                [...preload, join(directory, 'seed.ts'), name, 'process-archive'],
                {
                  cwd: web,
                  timeout: 25000,
                  env: {
                    ...app,
                    HOME: subdir,
                    TEST_DATABASE_URL: database,
                    QB_CLI_FIXTURE: 'created-by-runner',
                  },
                }
              )
            },
          }
        : {}
      const teamTest =
        withMail && smtp && name === 'opsupport'
          ? {
              async runAcknowledgements(mode) {
                const result = await execute(
                  'bun',
                  [...preload, join(directory, 'seed.ts'), name, 'inbound-ack', mode],
                  {
                    cwd: web,
                    timeout: 90000,
                    env: {
                      ...app,
                      HOME: subdir,
                      TEST_DATABASE_URL: database,
                      QB_CLI_FIXTURE: 'created-by-runner',
                    },
                  }
                )
                const record = result.stdout
                  .split('\n')
                  .find((line) => line.startsWith('CLI_TEST_ACK '))
                assert.ok(record, 'missing delivery outcomes')
                return JSON.parse(record.slice('CLI_TEST_ACK '.length))
              },
              async runAlerts(size, messages, withRetry = false) {
                await execute(
                  'bun',
                  [
                    ...preload,
                    join(directory, 'seed.ts'),
                    name,
                    'team-alerts',
                    String(size),
                    String(messages),
                    withRetry ? 'retry' : 'normal',
                  ],
                  {
                    cwd: web,
                    timeout: 120000,
                    env: {
                      ...app,
                      HOME: subdir,
                      TEST_DATABASE_URL: database,
                      QB_CLI_FIXTURE: 'created-by-runner',
                    },
                  }
                )
              },
            }
          : {}
      await fn({
        name,
        dir: subdir,
        origin,
        sql,
        ...fixture,
        ...exportTest,
        ...teamTest,
        mail: smtp?.sent,
        smtp,
        model,
        restart,
      })
    } finally {
      try {
        await releasePort(reservation)
        await close?.()
      } finally {
        try {
          await storage?.close()
          await smtp?.close()
          await model?.close()
          await sql.end({ timeout: 3 })
          await drop(prefix + name)
        } finally {
          // Each workspace has its own temporary home. Release its files
          // between scenarios, including on failure, to bound inode use.
          await rm(subdir, { recursive: true, force: true, maxRetries: 3 })
        }
      }
    }
  }
  try {
    const pkg = await installCli(dir, env, packed)
    const url = await create('base', 'template0')
    if (upgrade) schema = await previousSchema(packages, dir)
    await migrate(url, schema?.path)
    const runtime = {
      postgres: (await admin`SHOW server_version`)[0].server_version,
      bun: (await execute('bun', ['--version'], { env, cwd: dir })).stdout.trim(),
      platform: process.platform,
      arch: process.arch,
    }
    signal.throwIfAborted()
    await run({ workspace, env, dir, ...pkg, runtime, upgrades })
    return workspaces
  } finally {
    const errors = []
    for (const name of [...owned].reverse()) {
      try {
        await drop(name)
      } catch {
        errors.push(name)
      }
    }
    await admin.end({ timeout: 3 })
    await rm(dir, { recursive: true, force: true })
    if (errors.length) throw Error('Could not remove test databases: ' + errors.join(', '))
  }
}
