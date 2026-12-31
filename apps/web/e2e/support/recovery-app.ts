import { spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { closeSync, mkdirSync, openSync } from 'node:fs'
import { createServer } from 'node:net'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, type APIRequestContext } from '@playwright/test'
import { ensureStorageBucket } from '../utils/db-helpers'
import { isolatedSettingsBaseline } from './isolated-settings'
import { SUPPORT_RUN_DIR, supportEnv } from './env'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const env = supportEnv()

/** Dedicated local production server. Only ever signal our own child. */
export class RecoveryApp {
  private child?: ChildProcess
  private replicaPort?: number
  private readonly manualWorkflowSweep: boolean
  private readonly baseline = isolatedSettingsBaseline()

  constructor(options?: { manualWorkflowSweep?: boolean }) {
    this.manualWorkflowSweep = options?.manualWorkflowSweep ?? false
  }

  async setup() {
    const db = new URL(env.databaseUrl)
    if (
      env.app.E2E_HARNESS !== '1' ||
      !['127.0.0.1', 'localhost', '[::1]'].includes(db.hostname) ||
      !/(^|_)(test|e2e)(_|$)/.test(db.pathname.slice(1))
    ) {
      throw new Error('Workflow recovery needs a disposable local support test database')
    }

    // Fail before changing settings if a normal suite is already serving here.
    const probe = createServer()
    probe.listen(env.port, '127.0.0.1')
    await once(probe, 'listening')
    await new Promise<void>((done) => probe.close(() => done()))

    ensureStorageBucket()
    // A preceding isolated AI test can leave automatic replies enabled.
    // Exercise just the workflows and restore the prior settings afterward.
    await this.baseline.apply()
    mkdirSync(SUPPORT_RUN_DIR, { recursive: true })
    process.on('exit', this.cleanup)
  }

  private cleanup = () => this.child?.kill('SIGKILL')

  /** Run a second real consumer against this test's database. A single
   * process takes only one workflow dispatch job at a time. */
  async withReplica(request: APIRequestContext, exercise: () => Promise<void>) {
    this.checkRunning()
    const probe = createServer()
    probe.listen(0, '127.0.0.1')
    await once(probe, 'listening')
    const address = probe.address()
    await new Promise<void>((done) => probe.close(() => done()))
    if (!address || typeof address === 'string') throw new Error('Missing replica port')
    const replica = new RecoveryApp({ manualWorkflowSweep: this.manualWorkflowSweep })
    replica.replicaPort = address.port
    process.on('exit', replica.cleanup)
    try {
      await replica.start(request)
      await exercise()
    } finally {
      process.off('exit', replica.cleanup)
      if (replica.child) await replica.crash()
    }
  }

  async start(
    request: APIRequestContext,
    opts?: {
      /** Only for an explicit local upgrade test. The next start uses this checkout again. */
      previousWebRoot?: string
      /** Use a hard limit across all queues during the saturation check. */
      maxJobs?: number
      /** Fix the number of connections for tests that hold database locks. */
      dbPoolMax?: number
      gateMessageWrites?: boolean
      defaultPolling?: boolean
      pauseDispatch?: boolean
      pauseAssistantTurns?: boolean
      pauseWaits?: boolean
      pauseRatings?: boolean
      pauseEvents?: boolean
      pauseHooks?: boolean
      pauseReactions?: boolean
      pauseSync?: boolean
    }
  ) {
    if (this.child) {
      if (opts?.previousWebRoot) throw new Error('Stop the current build before switching versions')
      this.checkRunning()
      return
    }
    const paused = []
    if (opts?.pauseDispatch) paused.push('workflow-dispatch')
    if (opts?.pauseWaits) paused.push('workflow-wait')
    if (opts?.pauseRatings) paused.push('workflow-rating')
    if (opts?.pauseAssistantTurns) paused.push('workflow-assistant-turn')
    if (opts?.pauseEvents) paused.push('event-dispatch')
    if (opts?.pauseHooks) paused.push('events')
    if (opts?.pauseReactions) paused.push('event-reactions')
    if (opts?.pauseSync) paused.push('integration-sync')
    // Explicit sweep tests own the clock. A scheduled pass in the same
    // minute would consume the crossing before the test advances time.
    if (this.manualWorkflowSweep) paused.push('workflow-sweep')
    const webRoot = opts?.previousWebRoot ?? root
    const log = openSync(resolve(SUPPORT_RUN_DIR, 'app.log'), 'a')
    try {
      const preload = opts?.gateMessageWrites
        ? ['--preload', resolve(root, 'e2e/support/before-chat-lock.ts')]
        : []
      this.child = spawn(
        'bun',
        ['--no-env-file', ...preload, resolve(webRoot, '.output/server/index.mjs')],
        {
          cwd: webRoot,
          env: {
            PATH: process.env.PATH,
            HOME: process.env.HOME,
            ...env.app,
            ...(this.replicaPort ? { PORT: String(this.replicaPort) } : {}),
            ...(paused.length ? { QUACKBACK_DISABLED_JOBS: paused.join(',') } : {}),
            ...(opts?.maxJobs ? { JOB_MAX_CONCURRENCY: String(opts.maxJobs) } : {}),
            ...(opts?.dbPoolMax ? { DB_POOL_MAX: String(opts.dbPoolMax) } : {}),
            JOB_REAP_INTERVAL_MS: '500',
            ...(!opts?.defaultPolling ? { JOB_POLL_INTERVAL_MS: '100' } : {}),
          },
          stdio: ['ignore', log, log],
        }
      )
      await once(this.child, 'spawn')
    } catch (error) {
      this.child = undefined
      throw error
    } finally {
      closeSync(log)
    }

    const child = this.child
    const exited = once(child, 'exit')
    const url = this.replicaPort
      ? `http://acme.localhost:${this.replicaPort}/api/health/ready`
      : '/api/health/ready'
    try {
      await expect
        .poll(
          async () => {
            this.checkRunning()
            const probe = request
              .get(url, { timeout: 2_000, headers: { connection: 'close' } })
              .then(
                (response) => response.status(),
                (error: Error) => error.message.split('\n')[0]
              )
            const status = await Promise.race([probe, exited])
            this.checkRunning()
            return status
          },
          {
            timeout: 60_000,
            intervals: [100, 250, 500],
            message: `Waiting for ${url} (pid ${child.pid}). Check e2e/.auth/support/app.log`,
          }
        )
        .toBe(200)
    } catch (error) {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill('SIGKILL')
        await exited
      }
      this.child = undefined
      throw error
    }
  }

  private checkRunning() {
    const child = this.child
    if (!child || child.exitCode !== null || child.signalCode !== null) {
      const reason = child ? (child.signalCode ?? `code ${child.exitCode}`) : 'no child'
      throw new Error(
        `Support server exited unexpectedly (${reason}). Check e2e/.auth/support/app.log`
      )
    }
    return child
  }

  /** No graceful draining, shutdown handler or opportunity to acknowledge work. */
  async crash() {
    const child = this.checkRunning()
    const exited = once(child, 'exit')
    child.kill('SIGKILL')
    const [, signal] = await exited
    this.child = undefined
    expect(signal).toBe('SIGKILL')
  }

  async teardown() {
    try {
      if (this.child) await this.crash()
    } finally {
      process.off('exit', this.cleanup)
      await this.baseline.restore()
    }
  }
}
