/**
 * The admin change recorder: the row carries the acting teammate and the
 * request's headers, and no failure on the audit path reaches the caller, so
 * a change that committed is never reported as failed because of its audit row.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  recordAuditEvent: vi.fn(),
  getRequestHeaders: vi.fn(),
  principalRow: vi.fn(),
  logError: vi.fn(),
}))

vi.mock('../log', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../log')>()),
  recordAuditEvent: mocks.recordAuditEvent,
}))
vi.mock('@tanstack/react-start/server', () => ({ getRequestHeaders: mocks.getRequestHeaders }))
vi.mock('@/lib/server/logger', () => ({
  logger: { child: () => ({ error: mocks.logError, info: vi.fn(), debug: vi.fn() }) },
}))
vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: {
    select: () => ({
      from: () => ({ leftJoin: () => ({ where: () => ({ limit: mocks.principalRow }) }) }),
    }),
  },
}))

import type { PrincipalId } from '@quackback/ids'
import type { AuthContext } from '@/lib/server/functions/auth-helpers'
import { recordAdminChange, recordChangeByPrincipal } from '../admin-change'
import { auditableDestination, changedFields, urlHost } from '../redact'

const auth = {
  user: { id: 'user_1', email: 'you@example.com' },
  principal: { id: 'principal_1', role: 'admin', type: 'user' },
} as unknown as AuthContext
const headers = new Headers({ 'user-agent': 'test-agent' })
const change = { event: 'webhook.created', target: { type: 'webhook', id: 'webhook_1' } } as const

beforeEach(() => {
  vi.resetAllMocks()
  mocks.getRequestHeaders.mockReturnValue(headers)
})

describe('recordAdminChange', () => {
  it('records the change with the acting teammate and the request headers', async () => {
    await recordAdminChange(auth, change)
    expect(mocks.recordAuditEvent).toHaveBeenCalledWith({
      ...change,
      actor: {
        userId: 'user_1',
        email: 'you@example.com',
        role: 'admin',
        type: 'user',
        principalId: 'principal_1',
      },
      headers,
    })
  })

  it('does not fail the change when the audit write throws', async () => {
    const failure = new Error('audit store is down')
    mocks.recordAuditEvent.mockRejectedValue(failure)
    await expect(recordAdminChange(auth, change)).resolves.toBeUndefined()
    expect(mocks.logError).toHaveBeenCalledWith(
      { err: failure, event: 'webhook.created' },
      'recordAdminChange failed'
    )
  })

  it('does not fail the change when the actor cannot be read', async () => {
    await expect(recordAdminChange({} as AuthContext, change)).resolves.toBeUndefined()
    expect(mocks.recordAuditEvent).not.toHaveBeenCalled()
    expect(mocks.logError).toHaveBeenCalledTimes(1)
  })

  it('records without headers when no request is in scope', async () => {
    mocks.getRequestHeaders.mockImplementation(() => {
      throw new Error('no request')
    })
    await recordAdminChange(auth, change)
    expect(mocks.recordAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'webhook.created', headers: undefined })
    )
  })
})

describe('recordChangeByPrincipal', () => {
  const principalId = 'principal_1' as PrincipalId

  it('names the actor from the principal it is handed', async () => {
    mocks.principalRow.mockResolvedValue([
      { userId: 'user_1', role: 'admin', type: 'user', email: 'you@example.com' },
    ])
    await recordChangeByPrincipal(principalId, change)
    expect(mocks.recordAuditEvent).toHaveBeenCalledWith({
      ...change,
      actor: { userId: 'user_1', email: 'you@example.com', role: 'admin', type: 'user' },
      headers,
    })
  })

  it('still records, with no actor, for a principal that is gone', async () => {
    mocks.principalRow.mockResolvedValue([])
    await recordChangeByPrincipal(principalId, change)
    expect(mocks.recordAuditEvent).toHaveBeenCalledWith({ ...change, actor: {}, headers })
  })

  it('does not fail the change when the actor lookup throws', async () => {
    mocks.principalRow.mockRejectedValue(new Error('connection reset'))
    await expect(recordChangeByPrincipal(principalId, change)).resolves.toBeUndefined()
    expect(mocks.recordAuditEvent).not.toHaveBeenCalled()
    expect(mocks.logError).toHaveBeenCalledTimes(1)
  })
})

describe('what a row may show', () => {
  it('reduces a URL to its host', () => {
    expect(urlHost('https://hooks.acme.example:8443/in/TOKEN?key=TOKEN')).toBe(
      'hooks.acme.example:8443'
    )
    expect(urlHost('https://user:PASSWORD@hooks.acme.example/in')).toBe('hooks.acme.example')
    expect(urlHost('not a url')).toBeNull()
    expect(urlHost(null)).toBeNull()
  })

  it('keeps a plain destination id and reduces a delivery URL to its host', () => {
    expect(auditableDestination('C012345')).toBe('C012345')
    expect(auditableDestination('acme/api')).toBe('acme/api')
    expect(auditableDestination('https://hooks.acme.example/catch/TOKEN')).toBe(
      'hooks.acme.example'
    )
  })

  it('lists the fields an input set, without their values', () => {
    expect(
      changedFields({ url: 'https://x.example/TOKEN', status: undefined, events: [] })
    ).toEqual(['events', 'url'])
  })
})
