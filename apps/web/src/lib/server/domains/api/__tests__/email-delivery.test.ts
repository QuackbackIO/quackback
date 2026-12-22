import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ConflictError, ServiceUnavailableError, ValidationError } from '@/lib/shared/errors'
import { createId } from '@quackback/ids'
import { PERMISSIONS as P } from '@/lib/shared/permissions'
import type { ApiKeyScope } from '@/lib/shared/api-key-scopes'
import { requestAs } from './route-fixture'
import { personalContext } from './personal-context'
import { Route as configuration } from '@/routes/api/v1/settings/email/configuration'
import { Route as addresses } from '@/routes/api/v1/settings/email/addresses'
import { Route as address } from '@/routes/api/v1/settings/email/addresses.$addressId'
import { Route as addressTest } from '@/routes/api/v1/settings/email/addresses.$addressId.send-test'
import { Route as domain } from '@/routes/api/v1/settings/email/sending-domains.$sendingDomainId'
import { Route as verify } from '@/routes/api/v1/settings/email/sending-domains.$sendingDomainId.verify'
import { Route as forwarding } from '@/routes/api/v1/settings/email/forwarding'
import { Route as trust } from '@/routes/api/v1/settings/email/trust'
import { Route as sender } from '@/routes/api/v1/settings/email/sender'
import { Route as support } from '@/routes/api/v1/settings/email/support-sender'
import { Route as preview } from '@/routes/api/v1/settings/email/preview'
import { Route as send } from '@/routes/api/v1/settings/email/test'
import { Route as log } from '@/routes/api/v1/settings/email/log'

const channels = vi.hoisted(() => ({
  getEmailChannelConfig: vi.fn(),
  getSurfaceSender: vi.fn(),
  createSendingAddress: vi.fn(),
  updateSendingAddressName: vi.fn(),
  removeAddress: vi.fn(),
  setSenderChoice: vi.fn(),
  testAddress: vi.fn(),
  restartDomainChecks: vi.fn(),
  removeDomain: vi.fn(),
  createInboundRoute: vi.fn(),
  clearForwarding: vi.fn(),
  setTrust: vi.fn(),
}))
const services = vi.hoisted(() => ({
  recordAuditEvent: vi.fn(),
  listRecentEmailLog: vi.fn(),
  profileRow: vi.fn(),
  renderEmailPreview: vi.fn(),
  sendEmailTestToSelf: vi.fn(),
  incrementBucket: vi.fn(),
}))
vi.mock('../../channel-accounts/management', () => channels)
vi.mock('../account', () => ({ profileRow: services.profileRow }))
vi.mock('@/lib/server/audit/log', () => ({ recordAuditEvent: services.recordAuditEvent }))
vi.mock('@/lib/server/email/email-log.query', () => ({
  listRecentEmailLog: services.listRecentEmailLog,
}))
vi.mock('@/lib/server/email/email-preview', () => ({
  TEST_EMAILS_PER_HOUR: 2,
  renderEmailPreview: services.renderEmailPreview,
  sendEmailTestToSelf: services.sendEmailTestToSelf,
}))
vi.mock('@/lib/server/utils/rate-bucket', () => ({ incrementBucket: services.incrementBucket }))

const addressId = createId('channel_account'),
  sendingDomainId = createId('sending_domain')
const email = 'help@example.org'
const account = { id: addressId, config: { forwardingTarget: email, internal: 'hidden' } }
const actor = {
  principalId: createId('principal'),
  userId: createId('user'),
  name: 'Agent',
  email: 'agent@example.org',
}
const params = { addressId, sendingDomainId }
const base = 'settings/email/'
const admin = P.SETTINGS_MANAGE
const agent = P.CHANNEL_ACCOUNT_MANAGE
const delivery: ApiKeyScope[] = ['write:settings', 'write:access']
const inbox: ApiKeyScope[] = ['write:chat', 'write:access']

beforeEach(() => {
  vi.resetAllMocks()
  services.profileRow.mockResolvedValue(actor)
})

describe('email channel configuration', () => {
  it('omits workflow references, pause details and arbitrary channel configuration', async () => {
    const req = { path: base + 'configuration' }
    channels.getEmailChannelConfig.mockResolvedValue({
      sendingAddresses: [{ ...account, sendable: true }],
      inboundRoute: account,
      sendingPaused: { reason: 'hidden' },
      forwardingAddresses: [{ address: email, workflows: ['hidden'] }],
    })
    for (const denied of [
      personalContext(['read:settings'], admin),
      personalContext(['read:access'], agent),
      personalContext(['read:settings', 'read:access'], P.BOARD_MANAGE),
    ])
      expect((await requestAs(configuration, denied, req)).status).toBe(403)
    expect(channels.getEmailChannelConfig).not.toHaveBeenCalled()
    for (const permission of [admin, agent]) {
      const response = await requestAs(
        configuration,
        personalContext(['read:settings', 'read:access'], permission),
        req
      )
      const visible = { id: addressId, forwardingTarget: email }
      expect(await response.json()).toEqual({
        data: {
          sendingAddresses: [{ ...visible, sendable: true }],
          sendingPaused: true,
          forwardingAddresses: [email],
          inboundRoute: visible,
        },
      })
    }
  })

  it('shows the sender only for the requested product', async () => {
    const user = personalContext(['read:settings'], P.BOARD_MANAGE)
    channels.getSurfaceSender.mockResolvedValue({ address: email })
    expect((await requestAs(sender, user, { path: base + 'sender?surface=status' })).status).toBe(
      403
    )
    expect(channels.getSurfaceSender).not.toHaveBeenCalled()
    expect((await requestAs(sender, user, { path: base + 'sender?surface=feedback' })).status).toBe(
      200
    )
    expect(channels.getSurfaceSender).toHaveBeenCalledWith({ surface: 'feedback' })
  })

  it('only reads the last 50 log entries for a channel manager with chat access', async () => {
    const req = { path: base + 'log' }
    services.listRecentEmailLog.mockResolvedValue([])
    for (const denied of [
      personalContext(['read:chat'], admin),
      personalContext(['read:settings'], agent),
    ]) {
      expect((await requestAs(log, denied, req)).status).toBe(403)
    }
    expect(services.listRecentEmailLog).not.toHaveBeenCalled()
    expect((await requestAs(log, personalContext(['read:chat'], agent), req)).status).toBe(200)
    expect(services.listRecentEmailLog).toHaveBeenCalledWith(50)
  })

  for (const [route, path, method, body, permission, scopes, call, expected] of [
    [
      addresses,
      'addresses',
      'POST',
      { address: email },
      admin,
      delivery,
      channels.createSendingAddress,
      { address: email },
    ],
    [
      address,
      'addresses/' + addressId,
      'PATCH',
      { senderName: 'Team' },
      admin,
      delivery,
      channels.updateSendingAddressName,
      { id: addressId, senderName: 'Team' },
    ],
    [
      address,
      'addresses/' + addressId,
      'DELETE',
      undefined,
      admin,
      delivery,
      channels.removeAddress,
      { id: addressId },
    ],
    [
      verify,
      'sending-domains/' + sendingDomainId + '/verify',
      'POST',
      undefined,
      admin,
      delivery,
      channels.restartDomainChecks,
      { id: sendingDomainId },
    ],
    [
      domain,
      'sending-domains/' + sendingDomainId,
      'DELETE',
      undefined,
      admin,
      delivery,
      channels.removeDomain,
      { id: sendingDomainId },
    ],
    [
      sender,
      'sender',
      'PUT',
      { surface: 'feedback', mode: 'address', addressId },
      admin,
      delivery,
      channels.setSenderChoice,
      { surface: 'feedback', choice: { mode: 'address', id: addressId } },
    ],
    [
      sender,
      'sender',
      'PUT',
      { surface: 'status', mode: 'default' },
      admin,
      delivery,
      channels.setSenderChoice,
      { surface: 'status', choice: null },
    ],
    [
      sender,
      'sender',
      'PUT',
      { surface: 'support', mode: 'inbox' },
      admin,
      delivery,
      channels.setSenderChoice,
      { surface: 'support', choice: { mode: 'inbox' } },
    ],
    [
      support,
      'support-sender',
      'PUT',
      { mode: 'inbox' },
      agent,
      inbox,
      channels.setSenderChoice,
      { surface: 'support', choice: { mode: 'inbox' } },
    ],
    [
      trust,
      'trust',
      'PUT',
      { inboundTrust: 'strict' },
      agent,
      inbox,
      channels.setTrust,
      { inboundTrust: 'strict' },
    ],
    [
      forwarding,
      'forwarding',
      'PUT',
      { forwardingTarget: email, add: true },
      agent,
      inbox,
      channels.createInboundRoute,
      { forwardingTarget: email, add: true },
    ],
    [
      forwarding,
      'forwarding',
      'DELETE',
      { address: email },
      agent,
      inbox,
      channels.clearForwarding,
      email,
    ],
  ] as const) {
    it(
      method +
        ' ' +
        path.replace(addressId, ':addressId').replace(sendingDomainId, ':domainId') +
        (typeof expected === 'object' && 'surface' in expected
          ? ' (' + expected.surface + ')'
          : '') +
        ' checks both scopes and the matching role',
      async () => {
        const req = { path: base + path, params, method, body }
        for (const absent of scopes) {
          expect(
            (
              await requestAs(
                route,
                personalContext(
                  scopes.filter((s) => s !== absent),
                  permission
                ),
                req
              )
            ).status
          ).toBe(403)
        }
        expect(
          (
            await requestAs(
              route,
              personalContext(scopes, permission === admin ? agent : admin),
              req
            )
          ).status
        ).toBe(403)
        expect(call).not.toHaveBeenCalled()
        call.mockResolvedValue({ ok: true, ...account })
        const response = await requestAs(route, personalContext(scopes, permission), req)
        expect(response.status).toBe(route === addresses ? 201 : 200)
        const [input, audit] = call.mock.calls[0]!
        if (call === channels.clearForwarding) {
          expect(input).toBeTypeOf('function')
          expect(audit).toBe(expected)
        } else {
          expect(input).toEqual(expected)
          expect(audit).toBeTypeOf('function')
        }
      }
    )
  }

  it('records the API actor on the audit callback and strips internal address settings', async () => {
    const req = { path: base + 'addresses', method: 'POST', body: { address: email } } as const
    const caller = personalContext(delivery, admin)
    channels.createSendingAddress.mockImplementation(async (_input, audit) => {
      await audit({ action: 'test' })
      return { ...account, ok: true, madeDefault: false }
    })
    const response = await requestAs(addresses, caller, req)
    expect(await response.text()).not.toContain('hidden')
    expect(services.recordAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        actor: expect.objectContaining({
          authMethod: 'api_key',
          type: 'service',
          principalId: null,
        }),
        headers: expect.any(Headers),
      })
    )
  })

  it('rejects contradictory sender, forwarding and renaming instructions', async () => {
    for (const [route, path, method, body, scopes, permission] of [
      [sender, 'sender', 'PUT', { surface: 'status', mode: 'inbox' }, delivery, admin],
      [sender, 'sender', 'PUT', { surface: 'default', mode: 'address' }, delivery, admin],
      [support, 'support-sender', 'PUT', { surface: 'feedback', mode: 'inbox' }, inbox, agent],
      [support, 'support-sender', 'PUT', { mode: 'default', addressId }, inbox, agent],
      [
        forwarding,
        'forwarding',
        'PUT',
        { forwardingTarget: email, add: true, previous: email },
        inbox,
        agent,
      ],
      [address, 'addresses/' + addressId, 'PATCH', { senderName: 'Sender\nTeam' }, delivery, admin],
    ] as const) {
      expect(
        (
          await requestAs(route, personalContext(scopes, permission), {
            method,
            path: base + path,
            body,
            params,
          })
        ).status
      ).toBe(400)
    }
    expect(channels.setSenderChoice).not.toHaveBeenCalled()
    expect(channels.createInboundRoute).not.toHaveBeenCalled()
    expect(channels.updateSendingAddressName).not.toHaveBeenCalled()
  })
})
describe('personal email previews and tests', () => {
  it('requires personal and settings read scopes and passes the profile to the renderer', async () => {
    const path = base + 'preview?purposeId=new-comment&templateIndex=1&locale=en'
    for (const denied of [
      personalContext(['read:settings'], admin),
      personalContext(['read:account'], admin),
      personalContext(['read:settings', 'read:account'], P.TICKET_VIEW),
    ]) {
      expect((await requestAs(preview, denied, { path })).status).toBe(403)
    }
    expect(services.profileRow).not.toHaveBeenCalled()
    const user = personalContext(['read:settings', 'read:account'], P.BOARD_MANAGE)
    services.renderEmailPreview.mockResolvedValue({ html: 'Preview' })
    expect((await requestAs(preview, user, { path })).status).toBe(200)
    expect(services.renderEmailPreview).toHaveBeenCalledWith(
      { ...actor, permissions: [P.BOARD_MANAGE] },
      { purposeId: 'new-comment', templateIndex: 1, locale: 'en' }
    )
  })

  const testRequest = {
    path: base + 'test',
    method: 'POST',
    body: { purposeId: 'new-comment' },
  } as const
  const writer = personalContext(['write:account', 'write:feedback'], P.BOARD_MANAGE, admin)

  it.each([
    [P.SETTINGS_MANAGE, 'write:settings', 'tickets.resolved'],
    [P.CHANNEL_ACCOUNT_MANAGE, 'write:chat', 'support.new_message'],
    [P.BOARD_MANAGE, 'write:feedback', 'feedback.new_comment'],
    [P.CHANGELOG_MANAGE, 'write:changelog', 'changelog.new_entry'],
    [P.STATUS_PAGE_MANAGE, 'write:feedback', 'status.incident_or_maintenance'],
    [P.SETTINGS_MODERATION, 'write:feedback', 'feedback.moderation_decision'],
  ] as const)(
    'requires the purpose scope for a test email with %s',
    async (permission, scope, purposeId) => {
      const body = { purposeId }
      const accountOnly = personalContext(['write:account'], permission)
      expect((await requestAs(send, accountOnly, { ...testRequest, body })).status).toBe(403)
      expect(services.sendEmailTestToSelf).not.toHaveBeenCalled()

      const caller = personalContext(['write:account', scope], permission)
      services.sendEmailTestToSelf.mockResolvedValue({ ok: true })
      expect((await requestAs(send, caller, { ...testRequest, body })).status).toBe(200)
      expect(services.sendEmailTestToSelf).toHaveBeenCalledWith(
        { ...actor, permissions: [permission] },
        body
      )
    }
  )

  it('sends only to the caller and forwards permissions limited to the key scopes', async () => {
    for (const denied of [
      personalContext(['write:feedback'], P.BOARD_MANAGE),
      personalContext(['write:account', 'read:feedback'], P.BOARD_MANAGE),
    ]) {
      expect((await requestAs(send, denied, testRequest)).status).toBe(403)
    }
    expect(
      (await requestAs(send, writer, { ...testRequest, body: { purposeId: 'new-comment', email } }))
        .status
    ).toBe(400)
    expect(services.sendEmailTestToSelf).not.toHaveBeenCalled()
    services.sendEmailTestToSelf.mockResolvedValue({ ok: true })
    expect((await requestAs(send, writer, testRequest)).status).toBe(200)
    expect(services.sendEmailTestToSelf).toHaveBeenCalledWith(
      { ...actor, permissions: [P.BOARD_MANAGE] },
      testRequest.body
    )
  })
  it.each([
    ['FORBIDDEN', 403],
    ['RATE_LIMITED', 429],
    ['EMAIL_NOT_CONFIGURED', 400],
    ['NO_ADDRESS', 400],
    ['NOT_SENT', 503],
  ] as const)('returns an actionable status for %s', async (code, status) => {
    services.sendEmailTestToSelf.mockResolvedValue({ ok: false, code })
    const response = await requestAs(send, writer, testRequest)
    expect(response.status).toBe(status)
    if (code === 'NOT_SENT') {
      expect(await response.json()).toMatchObject({
        error: { code: 'TEST_EMAIL_NOT_SENT', message: 'Could not send the test email.' },
      })
    }
  })
  it('checks all three scopes and the hourly limit before requesting a test from an address', async () => {
    const scopes: ApiKeyScope[] = [...delivery, 'write:account']
    const caller = personalContext(scopes, admin)
    const req = {
      method: 'POST',
      path: base + 'addresses/' + addressId + '/send-test',
      params,
    } as const
    for (const absent of scopes) {
      expect(
        (
          await requestAs(
            addressTest,
            personalContext(
              scopes.filter((s) => s !== absent),
              admin
            ),
            req
          )
        ).status
      ).toBe(403)
    }
    expect(services.incrementBucket).not.toHaveBeenCalled()
    for (const count of [null, 3]) {
      services.incrementBucket.mockResolvedValueOnce({ count })
      expect((await requestAs(addressTest, caller, req)).status).toBe(429)
    }
    expect(channels.testAddress).not.toHaveBeenCalled()
    services.incrementBucket.mockResolvedValueOnce({ count: 2 })
    channels.testAddress.mockResolvedValue({ ok: true })
    expect((await requestAs(addressTest, caller, req)).status).toBe(200)
    expect(services.incrementBucket).toHaveBeenCalledWith({
      key: 'email-address-test:' + actor.principalId,
      windowSeconds: 3600,
    })
    expect(channels.testAddress).toHaveBeenCalledWith({ addressId }, { id: actor.userId })
  })
})

describe('email delivery failures', () => {
  const user = personalContext([...delivery, 'write:account'], admin)
  const provider = 'synthetic provider diagnostics'
  const add = { method: 'POST', path: base + 'addresses', body: { address: email } } as const

  it('keeps an unverified address out of the created response', async () => {
    channels.createSendingAddress.mockResolvedValue({
      ok: false,
      code: 'DOMAIN_NOT_VERIFIED',
      message: 'Verify the domain first.',
    })
    const result = await requestAs(addresses, user, add)
    expect(result.status).toBe(400)
    expect(await result.json()).toMatchObject({
      error: { code: 'DOMAIN_NOT_VERIFIED', message: 'Verify the domain first.' },
    })
  })

  for (const [route, call, request] of [
    [addresses, channels.createSendingAddress, add],
    [
      addressTest,
      channels.testAddress,
      { method: 'POST', path: base + 'addresses/' + addressId + '/send-test', params },
    ],
    [
      verify,
      channels.restartDomainChecks,
      { method: 'POST', path: base + 'sending-domains/' + sendingDomainId + '/verify', params },
    ],
    [
      domain,
      channels.removeDomain,
      { method: 'DELETE', path: base + 'sending-domains/' + sendingDomainId, params },
    ],
  ] as const) {
    it(
      'returns a safe 503 on ' +
        request.method +
        ' ' +
        request.path.replace(addressId, ':addressId').replace(sendingDomainId, ':domainId'),
      async () => {
        services.incrementBucket.mockResolvedValue({ count: 1 })
        call.mockRejectedValue(
          new ServiceUnavailableError('SENDING_DOMAIN_ACTION_FAILED', provider, new Error(provider))
        )
        const result = await requestAs(route, user, request)
        expect(result.status).toBe(503)
        const body = await result.json()
        expect(body).toMatchObject({
          error: {
            code: 'SENDING_DOMAIN_ACTION_FAILED',
            message: 'Could not complete the sending domain action.',
          },
        })
        expect(JSON.stringify(body)).not.toContain(provider)
      }
    )
  }

  for (const [route, call, request, code, status] of [
    [
      verify,
      channels.restartDomainChecks,
      { method: 'POST', path: base + 'sending-domains/' + sendingDomainId + '/verify', params },
      'SENDING_DOMAIN_ACTION_REFUSED',
      400,
    ],
    [
      sender,
      channels.setSenderChoice,
      { method: 'PUT', path: base + 'sender', body: { surface: 'support', mode: 'inbox' } },
      'EMAIL_SENDER_CHOICE_REFUSED',
      400,
    ],
    [
      forwarding,
      channels.createInboundRoute,
      { method: 'PUT', path: base + 'forwarding', body: { forwardingTarget: email } },
      'ADDRESS_IN_USE',
      409,
    ],
    [addresses, channels.createSendingAddress, add, 'EMAIL_DEFAULT_TEAM_MISSING', 409],
  ] as const) {
    it('preserves ' + code + ' without returning the underlying cause', async () => {
      const refusal =
        status === 400
          ? new ValidationError(code, 'Change the selection.', new Error(provider))
          : new ConflictError(code, 'Change the selection.')
      call.mockRejectedValue(refusal)
      const result = await requestAs(
        route,
        personalContext([...delivery, 'write:chat'], admin, agent),
        request
      )
      expect(result.status).toBe(status)
      expect(await result.json()).toEqual({ error: { code, message: 'Change the selection.' } })
    })
  }
})

describe('email delivery request boundaries', () => {
  const wrong = createId('board')
  const user = personalContext([...delivery, 'write:account'], admin)
  for (const [route, call, method, path, body] of [
    [
      address,
      channels.updateSendingAddressName,
      'PATCH',
      'addresses/' + wrong,
      { senderName: 'Team' },
    ],
    [address, channels.removeAddress, 'DELETE', 'addresses/' + wrong, undefined],
    [addressTest, channels.testAddress, 'POST', 'addresses/' + wrong + '/send-test', undefined],
    [
      verify,
      channels.restartDomainChecks,
      'POST',
      'sending-domains/' + wrong + '/verify',
      undefined,
    ],
    [domain, channels.removeDomain, 'DELETE', 'sending-domains/' + wrong, undefined],
  ] as const) {
    it('requires the correct ID type on ' + method + ' ' + path.replace(wrong, ':id'), async () => {
      const response = await requestAs(route, user, {
        method,
        path: base + path,
        body,
        params: { addressId: wrong, sendingDomainId: wrong },
      })
      expect(response.status).toBe(400)
      expect(call).not.toHaveBeenCalled()
      expect(services.incrementBucket).not.toHaveBeenCalled()
    })
  }

  for (const [route, call, method, path, body] of [
    [trust, channels.setTrust, 'PUT', 'trust', { inboundTrust: 'off' }],
    [forwarding, channels.clearForwarding, 'DELETE', 'forwarding', { address: email, extra: 1 }],
    [sender, channels.getSurfaceSender, 'GET', 'sender?surface=feedback&x=1', undefined],
  ] as const) {
    it('rejects invalid input before calling ' + method + ' ' + path, async () => {
      const response = await requestAs(
        route,
        personalContext([...inbox, 'read:settings'], agent, P.BOARD_MANAGE),
        { method, path: base + path, body }
      )
      expect(response.status).toBe(400)
      expect(call).not.toHaveBeenCalled()
    })
  }

  it('refuses a workspace key even with settings permission and the requested scopes', async () => {
    const workspace = personalContext(delivery, admin)
    workspace.apiKey.kind = 'workspace'
    delete workspace.scopePrincipalId
    const result = await requestAs(addresses, workspace, {
      method: 'POST',
      path: base + 'addresses',
      body: { address: email },
    })
    expect(result.status).toBe(403)
    expect(channels.createSendingAddress).not.toHaveBeenCalled()
  })
  it('checks the viewer after reducing permissions to the personal key scopes', async () => {
    const { testTemplate } = await import('../email-delivery')
    await expect(
      testTemplate(personalContext(['write:account'], P.BOARD_MANAGE), { purposeId: 'new-comment' })
    ).rejects.toMatchObject({ code: 'FORBIDDEN' })
    expect(services.sendEmailTestToSelf).not.toHaveBeenCalled()
  })
})
