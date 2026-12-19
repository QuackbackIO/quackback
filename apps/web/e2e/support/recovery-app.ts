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
  private readonly baseline = isolatedSettingsBaseline()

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

  async start(request: APIRequestContext, opts?: { pauseDispatch?: boolean }) {
    if (this.child) {
      this.checkRunning()
      return
    }
    const log = openSync(resolve(SUPPORT_RUN_DIR, 'app.log'), 'a')
    try {
      this.child = spawn('bun', ['--no-env-file', resolve(root, '.output/server/index.mjs')], {
        cwd: root,
        env: {
          PATH: process.env.PATH,
          HOME: process.env.HOME,
          ...env.app,
          ...(opts?.pauseDispatch ? { QUACKBACK_DISABLED_JOBS: 'workflow-dispatch' } : {}),
          JOB_REAP_INTERVAL_MS: '500',
          JOB_POLL_INTERVAL_MS: '100',
        },
        stdio: ['ignore', log, log],
      })
      await once(this.child, 'spawn')
    } finally {
      closeSync(log)
    }
    await expect
      .poll(
        async () => {
          this.checkRunning()
          const ready = await request.get('/api/health/ready', { timeout: 2_000 }).catch(() => null)
          return ready?.status()
        },
        { timeout: 30_000, message: 'production server to become ready' }
      )
      .toBe(200)
  }

  private checkRunning() {
    if (!this.child || this.child.exitCode !== null || this.child.signalCode !== null) {
      throw new Error('Support server exited unexpectedly. Check e2e/.auth/support/app.log')
    }
    return this.child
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
