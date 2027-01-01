/**
 * Unit tests for the audit log helper.
 *
 * Confirms the helper builds rows with the right shape, defaults
 * outcome to 'success', extracts IP/UA from common request headers,
 * and swallows insert errors so audit failures never block the
 * primary action (audit is best-effort, not transactional with the
 * mutation it records).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { UserId } from '@quackback/ids'

vi.mock('@/lib/server/config', () => ({ config: { trustedProxyHops: 2 } }))

const mockInsertValues = vi.fn()
const mockInsert = vi.fn()

vi.mock('@/lib/server/db', () => ({
  db: {
    insert: (...args: unknown[]) => mockInsert(...args),
  },
  auditLog: { __table: 'audit_log' },
}))

const { recordAuditEvent, withAuditEvent, actorFromAuth } = await import('../log')

beforeEach(() => {
  vi.clearAllMocks()
  mockInsertValues.mockResolvedValue(undefined)
  mockInsert.mockReturnValue({ values: mockInsertValues })
})

vi.mock('@/lib/server/domains/settings/settings.service', () => ({
  getAuthConfig: async () => ({}),
  updateAuthConfig: async () => {
    throw new Error('Failed query: select $1\nparams: private-9fb4')
  },
}))
vi.mock('@/lib/server/auth/sign-in-method-availability', () => ({
  signInMethodGuard: async () => undefined,
}))

it('omits bound values from failed sign-in settings audits', async () => {
  const { changeSignInMethods } = await import('@/lib/server/domains/settings/sign-in-management')
  await expect(
    changeSignInMethods(
      { actor: {}, headers: new Headers() },
      { oauth: { password: true }, ssoOidc: { enabled: false } }
    )
  ).rejects.toThrow('private-9fb4')
  expect(mockInsertValues.mock.calls.map(([row]) => row.metadata.reason)).toEqual([
    'Failed query: select $1',
    'Failed query: select $1',
  ])
})

describe('recordAuditEvent', () => {
  it('records an event with the supplied actor, target, and metadata', async () => {
    await recordAuditEvent({
      event: 'sso.enforcement.domain.enabled',
      actor: {
        userId: 'user_01h' as UserId,
        email: 'admin@example.com',
        role: 'admin',
      },
      target: { type: 'sso_verified_domain', id: 'domain_01h' },
      before: { enforced: false },
      after: { enforced: true },
      metadata: { domain: 'example.com' },
    })

    expect(mockInsert).toHaveBeenCalledTimes(1)
    expect(mockInsertValues).toHaveBeenCalledTimes(1)

    const row = mockInsertValues.mock.calls[0][0]
    expect(row).toMatchObject({
      eventType: 'sso.enforcement.domain.enabled',
      eventOutcome: 'success',
      actorUserId: 'user_01h',
      actorEmail: 'admin@example.com',
      actorRole: 'admin',
      targetType: 'sso_verified_domain',
      targetId: 'domain_01h',
      beforeValue: { enforced: false },
      afterValue: { enforced: true },
      metadata: { domain: 'example.com' },
    })
  })

  it('defaults outcome to success when omitted', async () => {
    await recordAuditEvent({
      event: 'auth.password.disabled',
      actor: { email: 'a@b.com' },
    })

    expect(mockInsertValues.mock.calls[0][0].eventOutcome).toBe('success')
  })

  it('records explicit failure outcome', async () => {
    await recordAuditEvent({
      event: 'auth.method.blocked',
      outcome: 'failure',
      actor: { email: 'a@b.com' },
    })

    expect(mockInsertValues.mock.calls[0][0].eventOutcome).toBe('failure')
  })

  it('extracts ip and user-agent from headers', async () => {
    const headers = new Headers({
      'x-forwarded-for': '203.0.113.45, 10.0.0.1',
      'user-agent': 'Mozilla/5.0 (Test)',
    })

    await recordAuditEvent({
      event: 'sso.config.changed',
      actor: { email: 'a@b.com' },
      headers,
    })

    const row = mockInsertValues.mock.calls[0][0]
    expect(row.actorIp).toBe('203.0.113.45')
    expect(row.actorUserAgent).toBe('Mozilla/5.0 (Test)')
  })

  it('swallows insert errors and does not throw', async () => {
    mockInsertValues.mockRejectedValueOnce(new Error('connection refused'))

    await expect(
      recordAuditEvent({ event: 'sso.config.changed', actor: { email: 'a@b.com' } })
    ).resolves.toBeUndefined()
  })

  it('omits actor user id when actor is anonymous', async () => {
    await recordAuditEvent({
      event: 'auth.method.blocked',
      actor: { email: 'unknown@example.com' },
    })

    const row = mockInsertValues.mock.calls[0][0]
    expect(row.actorUserId).toBeNull()
  })

  it('populates request_id from x-request-id header', async () => {
    const headers = new Headers({ 'x-request-id': 'req_abc123' })
    await recordAuditEvent({
      event: 'portal.visibility.changed',
      actor: { userId: 'user_1' as UserId },
      headers,
    })
    const row = mockInsertValues.mock.calls[0][0]
    expect(row.requestId).toBe('req_abc123')
  })

  it('falls back to x-correlation-id when x-request-id is absent', async () => {
    const headers = new Headers({ 'x-correlation-id': 'corr_xyz' })
    await recordAuditEvent({
      event: 'portal.visibility.changed',
      actor: { userId: 'user_1' as UserId },
      headers,
    })
    const row = mockInsertValues.mock.calls[0][0]
    expect(row.requestId).toBe('corr_xyz')
  })

  it('populates actor_type and auth_method when provided', async () => {
    await recordAuditEvent({
      event: 'auth.signin.success',
      actor: { userId: 'user_1' as UserId, type: 'user', authMethod: 'sso' },
    })
    const row = mockInsertValues.mock.calls[0][0]
    expect(row.actorType).toBe('user')
    expect(row.authMethod).toBe('sso')
  })

  it('leaves request_id null when no headers are provided', async () => {
    await recordAuditEvent({
      event: 'portal.visibility.changed',
      actor: { userId: 'user_1' as UserId },
    })
    const row = mockInsertValues.mock.calls[0][0]
    expect(row.requestId).toBeNull()
  })

  describe('request_id hardening (DoS resistance)', () => {
    // The request_id column is indexed (btree, see audit-log schema 0070).
    // PostgreSQL btree rejects oversized values, and recordAuditEvent
    // swallows insert failures — so an attacker who can set an arbitrary
    // x-request-id header (most reverse-proxy setups pass it through)
    // could cause security events to silently disappear by sending a
    // multi-KB header on a path that audits failure (e.g. failed sign-in).
    // Cap the stored value to keep the insert safely under the index limit.

    it('caps a long x-request-id header to a sane length', async () => {
      const huge = 'x'.repeat(10_000)
      const headers = new Headers({ 'x-request-id': huge })
      await recordAuditEvent({
        event: 'auth.signin.failed',
        actor: {},
        headers,
      })
      const row = mockInsertValues.mock.calls[0][0]
      // Stored value must be bounded — pick any reasonable cap.
      expect(row.requestId.length).toBeLessThanOrEqual(256)
      expect(row.requestId.length).toBeGreaterThan(0)
    })

    it('caps a long x-correlation-id header to the same limit', async () => {
      const huge = 'y'.repeat(5_000)
      const headers = new Headers({ 'x-correlation-id': huge })
      await recordAuditEvent({
        event: 'auth.signin.failed',
        actor: {},
        headers,
      })
      const row = mockInsertValues.mock.calls[0][0]
      expect(row.requestId.length).toBeLessThanOrEqual(256)
    })

    it('preserves short request-ids unchanged', async () => {
      const normal = 'req_01k9abc123def456ghi789jkl'
      const headers = new Headers({ 'x-request-id': normal })
      await recordAuditEvent({
        event: 'portal.visibility.changed',
        actor: { userId: 'user_1' as UserId },
        headers,
      })
      const row = mockInsertValues.mock.calls[0][0]
      expect(row.requestId).toBe(normal)
    })
  })
})

describe('the actor role name', () => {
  it('still writes the row, with only the tier, when the role name cannot be read', async () => {
    // The mocked db has no select, so the lookup fails.
    await recordAuditEvent({
      event: 'webhook.created',
      actor: { email: 'a@b.com', role: 'member', principalId: 'principal_1' as never },
      metadata: { host: 'example.com' },
    })

    const row = mockInsertValues.mock.calls[0][0]
    expect(row).toMatchObject({ actorRole: 'member', metadata: { host: 'example.com' } })
  })
})

describe('actorFromAuth', () => {
  it('maps requireAuth output into an AuditActor including type', () => {
    const actor = actorFromAuth({
      user: { id: 'user_admin1' as never, email: 'admin@example.com', name: 'A', image: null },
      principal: { id: 'principal_admin1' as never, role: 'admin', type: 'user' },
      settings: { id: 'workspace_1' as never, slug: 's', name: 'n', logoKey: null },
      permissions: [],
      scope: 'dashboard',
    })

    expect(actor).toEqual({
      userId: 'user_admin1',
      email: 'admin@example.com',
      role: 'admin',
      type: 'user',
      principalId: 'principal_admin1',
    })
  })
})

describe('withAuditEvent', () => {
  it('records success and returns the mutation result', async () => {
    const result = await withAuditEvent(
      {
        event: 'sso.config.changed',
        actor: { email: 'a@b.com' },
        metadata: { field: 'clientSecret' },
      },
      async () => ({ ok: true })
    )

    expect(result).toEqual({ ok: true })
    expect(mockInsertValues).toHaveBeenCalledTimes(1)
    expect(mockInsertValues.mock.calls[0][0].eventOutcome).toBe('success')
  })

  it('records failure with reason from error.code and rethrows', async () => {
    class MyError extends Error {
      code = 'SSO_DOMAIN_VERIFIED'
    }

    await expect(
      withAuditEvent({ event: 'sso.config.changed', actor: { email: 'a@b.com' } }, async () => {
        throw new MyError('boom')
      })
    ).rejects.toThrow('boom')

    expect(mockInsertValues).toHaveBeenCalledTimes(1)
    const row = mockInsertValues.mock.calls[0][0]
    expect(row.eventOutcome).toBe('failure')
    expect(row.metadata).toMatchObject({ reason: 'SSO_DOMAIN_VERIFIED' })
  })

  it('falls back to error message when no code is present', async () => {
    await expect(
      withAuditEvent({ event: 'sso.config.changed', actor: { email: 'a@b.com' } }, async () => {
        throw new Error('plain failure')
      })
    ).rejects.toThrow('plain failure')

    expect(mockInsertValues.mock.calls[0][0].metadata).toMatchObject({ reason: 'plain failure' })
  })

  it('omits bound values from the failure reason and rethrows the original error', async () => {
    const error = new Error('Failed query: select $1\nparams: private-9fb4')
    await expect(
      withAuditEvent({ event: 'sso.config.changed', actor: {} }, async () => {
        throw error
      })
    ).rejects.toBe(error)
    expect(mockInsertValues.mock.calls[0][0].metadata.reason).toBe('Failed query: select $1')
  })

  it('caps reason length to keep PII out of unbounded error messages', async () => {
    const longMessage = 'x'.repeat(500)
    await expect(
      withAuditEvent({ event: 'sso.config.changed', actor: { email: 'a@b.com' } }, async () => {
        throw new Error(longMessage)
      })
    ).rejects.toThrow()

    const reason = (mockInsertValues.mock.calls[0][0].metadata as { reason: string }).reason
    expect(reason.length).toBeLessThanOrEqual(200)
  })

  it('preserves caller-supplied metadata on the failure event', async () => {
    await expect(
      withAuditEvent(
        {
          event: 'sso.config.changed',
          actor: { email: 'a@b.com' },
          metadata: { field: 'clientSecret', action: 'set' },
        },
        async () => {
          throw new Error('boom')
        }
      )
    ).rejects.toThrow('boom')

    expect(mockInsertValues.mock.calls[0][0].metadata).toMatchObject({
      field: 'clientSecret',
      action: 'set',
      reason: 'boom',
    })
  })
})

describe('recordAuditEvent attribution', () => {
  const ON_BEHALF = 'principal_01h455vb4pex5vsknk084sn02r'

  it('leaves every attribution column null outside any boundary', async () => {
    await recordAuditEvent({ event: 'sso.config.changed', actor: { email: 'a@b.com' } })
    expect(mockInsertValues.mock.calls[0][0]).toMatchObject({
      channel: null,
      credentialKind: null,
      credentialId: null,
      clientName: null,
      onBehalfOfPrincipalId: null,
    })
  })

  it.each([
    ['ui', { channel: 'ui' }, { channel: 'ui', credentialKind: null, clientName: null }],
    [
      'api',
      {
        channel: 'api',
        credentialKind: 'api_key',
        credentialId: 'apikey_01h455vb4pex5vsknk084sn02q',
        clientName: 'Zapier',
        onBehalfOfPrincipalId: ON_BEHALF,
      },
      {
        channel: 'api',
        credentialKind: 'api_key',
        credentialId: 'apikey_01h455vb4pex5vsknk084sn02q',
        clientName: 'Zapier',
        onBehalfOfPrincipalId: ON_BEHALF,
      },
    ],
    [
      'mcp',
      {
        channel: 'mcp',
        credentialKind: 'oauth_client',
        credentialId: 'client_abc',
        clientName: 'Claude Desktop',
        onBehalfOfPrincipalId: ON_BEHALF,
      },
      {
        channel: 'mcp',
        credentialKind: 'oauth_client',
        credentialId: 'client_abc',
        clientName: 'Claude Desktop',
        onBehalfOfPrincipalId: ON_BEHALF,
      },
    ],
    [
      'assistant',
      { channel: 'assistant', clientName: 'Quinn', onBehalfOfPrincipalId: ON_BEHALF },
      { channel: 'assistant', credentialKind: null, onBehalfOfPrincipalId: ON_BEHALF },
    ],
    [
      'workflow',
      { channel: 'workflow', clientName: 'Auto-close' },
      { channel: 'workflow', clientName: 'Auto-close', onBehalfOfPrincipalId: null },
    ],
    ['system', { channel: 'system' }, { channel: 'system', credentialId: null }],
  ] as const)(
    'stamps the %s boundary onto the row without the caller passing it',
    async (_name, attribution, expected) => {
      const { runWithAuditAttribution } = await import('../attribution')
      await runWithAuditAttribution(attribution as never, async () => {
        // Recorded after an await, the way real call sites run.
        await Promise.resolve()
        await recordAuditEvent({ event: 'sso.config.changed', actor: { email: 'a@b.com' } })
      })
      expect(mockInsertValues.mock.calls[0][0]).toMatchObject(expected)
    }
  )

  it('stamps the boundary onto the transactional insert too', async () => {
    const { runWithAuditAttribution } = await import('../attribution')
    const { recordAuditEventInTransaction } = await import('../log')
    const txValues = vi.fn((_row: unknown) => ({ returning: async () => [{ id: 'audit_row' }] }))
    const tx = { insert: vi.fn(() => ({ values: txValues })) }
    await runWithAuditAttribution(
      { channel: 'assistant', clientName: 'Quinn', onBehalfOfPrincipalId: ON_BEHALF as never },
      () =>
        recordAuditEventInTransaction(tx as never, {
          event: 'copilot.settings.applied',
          actor: { email: 'a@b.com' },
        })
    )
    expect(txValues.mock.calls[0][0]).toMatchObject({
      channel: 'assistant',
      clientName: 'Quinn',
      onBehalfOfPrincipalId: ON_BEHALF,
    })
  })
})
