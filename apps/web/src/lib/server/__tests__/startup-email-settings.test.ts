/**
 * The email settings (default From, log sink, SES tenant hooks) must be in
 * place before the first send. The job worker used to start at the same time
 * as the lazy import that installs them, so an early send could go out
 * without them.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { getEmailFrom } from '@quackback/email'
import { withWorkspace } from './workspace-scope'

const seenAtWorkerStart = vi.hoisted(() => ({ from: null as string | null }))

vi.mock('../jobs/worker', async () => {
  const { getEmailFrom: from } = await import('@quackback/email')
  return {
    // A send made the moment the worker starts, inside a workspace scope.
    startJobWorker: async () => {
      seenAtWorkerStart.from = from()
    },
    stopJobWorker: async () => {},
  }
})

describe('email settings at startup', () => {
  beforeEach(() => {
    vi.stubEnv('EMAIL_FROM', 'Fleet <noreply@fleet.example>')
    vi.stubEnv('QUACKBACK_TENANCY', 'pooled')
    seenAtWorkerStart.from = null
  })

  it('installs the default From resolver before the job worker starts', async () => {
    const { startJobWorkerAfterEmailSettings } = await import('../startup')
    await withWorkspace('inst_alpha', () => startJobWorkerAfterEmailSettings())
    expect(seenAtWorkerStart.from).toBe('support@inst_alpha.example.com')
  })

  it('installEmailSettings is idempotent and installs the resolver', async () => {
    const { installEmailSettings } = await import('../startup')
    await Promise.all([installEmailSettings(), installEmailSettings()])
    withWorkspace('inst_bravo', () => {
      expect(getEmailFrom()).toBe('support@inst_bravo.example.com')
    })
  })
})
