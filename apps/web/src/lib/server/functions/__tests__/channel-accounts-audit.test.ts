/**
 * Email channel changes write audit rows: sending addresses, the domains
 * behind them, which address each kind of email sends from, and the inbound
 * route. A refusal handed back as a value, and a change that did not happen,
 * write nothing.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

type AnyHandler = (args?: { data: Record<string, unknown> }) => Promise<unknown>

vi.mock('@tanstack/react-start', () => ({
  createServerFn: () => {
    const chain = {
      validator() {
        return chain
      },
      handler: (fn: AnyHandler) => fn,
    }
    return chain
  },
}))

const mocks = vi.hoisted(() => ({
  requireAuth: vi.fn(),
  record: vi.fn(),
  restart: vi.fn(),
  deleteDomain: vi.fn(),
  addAddress: vi.fn(),
  removeAddress: vi.fn(),
  sendTest: vi.fn(),
  getEmailSenders: vi.fn(),
  setEmailSender: vi.fn(),
  updateName: vi.fn(),
  setForwarding: vi.fn(),
  clearForwarding: vi.fn(),
  updateTrust: vi.fn(),
  getAccount: vi.fn(),
  getDomain: vi.fn(),
  reconcile: vi.fn(),
}))

vi.mock('@/lib/server/audit/admin-change', () => ({ recordAdminChange: mocks.record }))
vi.mock('@/lib/server/functions/auth-helpers', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/functions/auth-helpers')>()),
  requireAuth: mocks.requireAuth,
}))
vi.mock('@/lib/server/domains/channel-accounts/email-senders', () => ({
  getEmailSenders: mocks.getEmailSenders,
  setEmailSender: mocks.setEmailSender,
}))
vi.mock('@/lib/server/domains/channel-accounts/sending-address', () => ({
  addSendingAddress: mocks.addAddress,
  removeSendingAddress: mocks.removeAddress,
  sendTestEmail: mocks.sendTest,
  addressModeFor: vi.fn(),
}))
vi.mock('@/lib/server/domains/channel-accounts/ses-tenant-queue', () => ({
  enqueueSesTenantReconcile: mocks.reconcile,
}))
vi.mock('@/lib/server/domains/settings/settings.helpers', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/domains/settings/settings.helpers')>()),
  requireSettingsCached: async () => ({ name: 'Acme' }),
}))
vi.mock(
  '@/lib/server/domains/channel-accounts/channel-account.service',
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import('@/lib/server/domains/channel-accounts/channel-account.service')
    >()),
    defaultTeamId: async () => 'team_1',
    deleteSendingDomain: mocks.deleteDomain,
    updateSendingAddressName: mocks.updateName,
    setInboundForwardingTarget: mocks.setForwarding,
    clearInboundForwarding: mocks.clearForwarding,
    updateInboundTrust: mocks.updateTrust,
    getChannelAccount: mocks.getAccount,
    getSendingDomain: mocks.getDomain,
  })
)
vi.mock('@/lib/server/domains/channel-accounts/sending-identity', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('@/lib/server/domains/channel-accounts/sending-identity')
  >()),
  restartSendingDomainChecks: mocks.restart,
}))

const fns = await import('../channel-accounts')
const call = (name: keyof typeof fns) => fns[name] as unknown as AnyHandler

const AUTH = {
  user: { id: 'user_1', email: 'you@example.com' },
  principal: { id: 'principal_1', role: 'admin', type: 'user' },
  permissions: ['settings.manage', 'channel_account.manage', 'conversation.manage'],
  scope: 'dashboard',
}

const account = (overrides: Record<string, unknown> = {}) => ({
  id: 'channel_account_1',
  channelType: 'email',
  role: 'sending',
  address: 'hello@acme.example',
  senderName: 'Acme',
  createdAt: new Date('2026-01-01T00:00:00.000Z'),
  updatedAt: new Date('2026-01-01T00:00:00.000Z'),
  ...overrides,
})

beforeEach(() => {
  vi.resetAllMocks()
  mocks.requireAuth.mockResolvedValue(AUTH)
  mocks.getEmailSenders.mockResolvedValue(new Map())
})

describe('sending address audit rows', () => {
  it('records an added address', async () => {
    mocks.addAddress.mockResolvedValue({ ok: true, account: account() })
    await call('createSendingAddressFn')({
      data: { address: 'hello@acme.example', senderName: 'Acme' },
    })
    expect(mocks.record).toHaveBeenCalledTimes(1)
    expect(mocks.record).toHaveBeenCalledWith(AUTH, {
      event: 'email.sending_address.added',
      target: { type: 'channel_account', id: 'channel_account_1' },
      after: { address: 'hello@acme.example', senderName: 'Acme' },
      metadata: { madeDefault: false },
    })
  })

  it('records nothing for an address refused as a value', async () => {
    const refusal = { ok: false, code: 'DOMAIN_NOT_VERIFIED', message: 'Verify the domain first.' }
    mocks.addAddress.mockResolvedValue(refusal)
    await expect(
      call('createSendingAddressFn')({ data: { address: 'hello@acme.example' } })
    ).resolves.toEqual(refusal)
    expect(mocks.record).not.toHaveBeenCalled()
  })

  it('records a renamed address', async () => {
    mocks.updateName.mockResolvedValue(account({ senderName: 'Acme Support' }))
    await call('updateSendingAddressNameFn')({
      data: { id: 'channel_account_1', senderName: 'Acme Support' },
    })
    expect(mocks.record).toHaveBeenCalledTimes(1)
    expect(mocks.record).toHaveBeenCalledWith(AUTH, {
      event: 'email.sending_address.renamed',
      target: { type: 'channel_account', id: 'channel_account_1' },
      after: { address: 'hello@acme.example', senderName: 'Acme Support' },
    })
  })

  it('records a removed address with the address it was', async () => {
    mocks.getAccount.mockResolvedValue(account())
    mocks.removeAddress.mockResolvedValue({ lastOnDomain: null })
    await call('deleteChannelAccountFn')({ data: { id: 'channel_account_1' } })
    expect(mocks.record).toHaveBeenCalledTimes(1)
    expect(mocks.record).toHaveBeenCalledWith(AUTH, {
      event: 'email.sending_address.removed',
      target: { type: 'channel_account', id: 'channel_account_1' },
      before: { address: 'hello@acme.example', senderName: 'Acme' },
    })
  })

  it('records nothing for an address that was already gone', async () => {
    mocks.getAccount.mockResolvedValue(null)
    mocks.removeAddress.mockResolvedValue({ lastOnDomain: null })
    await call('deleteChannelAccountFn')({ data: { id: 'channel_account_1' } })
    expect(mocks.record).not.toHaveBeenCalled()
  })

  it('records nothing for a removal that is refused', async () => {
    mocks.getAccount.mockResolvedValue(account({ role: 'inbound' }))
    mocks.removeAddress.mockRejectedValue(new Error('That sending address no longer exists.'))
    await expect(
      call('deleteChannelAccountFn')({ data: { id: 'channel_account_1' } })
    ).rejects.toThrow('no longer exists')
    expect(mocks.record).not.toHaveBeenCalled()
  })

  it('records which address a kind of email sends from', async () => {
    await call('setEmailSenderFn')({
      data: { surface: 'default', choice: { mode: 'address', id: 'channel_account_1' } },
    })
    await call('setEmailSenderFn')({ data: { surface: 'support', choice: null } })

    expect(mocks.record.mock.calls.map(([, change]) => change)).toEqual([
      {
        event: 'email.sender.changed',
        target: { type: 'settings' },
        after: { surface: 'default', mode: 'address', channelAccountId: 'channel_account_1' },
      },
      {
        event: 'email.sender.changed',
        target: { type: 'settings' },
        after: { surface: 'support', mode: 'default', channelAccountId: null },
      },
    ])
  })
})

describe('sending domain audit rows', () => {
  it('records restarted checks with the domain name', async () => {
    mocks.restart.mockResolvedValue({
      id: 'sending_domain_1',
      domain: 'acme.example',
      status: 'pending',
      dnsRecords: [],
      verifiedAt: null,
      mailFromLabel: 'qb-bounce',
      pendingSigningKey: 'SEALED-SIGNING-KEY',
      autoCheckUntil: null,
      preflight: {},
      lastCheckedAt: null,
    })
    await call('restartSendingDomainChecksFn')({ data: { id: 'sending_domain_1' } })
    expect(mocks.record).toHaveBeenCalledTimes(1)
    expect(mocks.record).toHaveBeenCalledWith(AUTH, {
      event: 'email.sending_domain.check_restarted',
      target: { type: 'sending_domain', id: 'sending_domain_1' },
      metadata: { domain: 'acme.example' },
    })
    expect(JSON.stringify(mocks.record.mock.calls)).not.toContain('SEALED-SIGNING-KEY')
  })

  it('records nothing for a domain that is gone', async () => {
    mocks.restart.mockResolvedValue(null)
    await expect(
      call('restartSendingDomainChecksFn')({ data: { id: 'sending_domain_1' } })
    ).rejects.toThrow()
    expect(mocks.record).not.toHaveBeenCalled()
  })

  it('records a removed domain with its name', async () => {
    mocks.getDomain.mockResolvedValue({ id: 'sending_domain_1', domain: 'acme.example' })
    await call('deleteSendingDomainFn')({ data: { id: 'sending_domain_1' } })
    expect(mocks.deleteDomain).toHaveBeenCalledWith('sending_domain_1')
    expect(mocks.record).toHaveBeenCalledTimes(1)
    expect(mocks.record).toHaveBeenCalledWith(AUTH, {
      event: 'email.sending_domain.removed',
      target: { type: 'sending_domain', id: 'sending_domain_1' },
      before: { domain: 'acme.example' },
    })
  })

  it('records nothing for a domain that was already gone', async () => {
    mocks.getDomain.mockResolvedValue(null)
    await call('deleteSendingDomainFn')({ data: { id: 'sending_domain_1' } })
    expect(mocks.record).not.toHaveBeenCalled()
  })

  it('records nothing when the removal fails', async () => {
    mocks.getDomain.mockResolvedValue({ id: 'sending_domain_1', domain: 'acme.example' })
    mocks.deleteDomain.mockRejectedValue(new Error('connection reset'))
    await expect(
      call('deleteSendingDomainFn')({ data: { id: 'sending_domain_1' } })
    ).rejects.toThrow()
    expect(mocks.record).not.toHaveBeenCalled()
  })
})

describe('inbound route audit rows', () => {
  const route = account({ id: 'channel_account_2', role: 'inbound' })

  it('records a forwarding address being set', async () => {
    mocks.setForwarding.mockResolvedValue(route)
    await call('createInboundRouteFn')({ data: { forwardingTarget: 'support@acme.example' } })
    expect(mocks.record).toHaveBeenCalledTimes(1)
    expect(mocks.record).toHaveBeenCalledWith(AUTH, {
      event: 'email.inbound_forwarding.set',
      target: { type: 'channel_account', id: 'channel_account_2' },
      after: { forwardingTarget: 'support@acme.example' },
    })
  })

  it('retains the selected forwarding address through dashboard changes and audit events', async () => {
    const previous = 'help@acme.example'
    const forwardingTarget = 'support@acme.example'
    const target = { type: 'channel_account', id: 'channel_account_2' }
    mocks.setForwarding.mockResolvedValue(route)
    mocks.clearForwarding.mockResolvedValue(route)

    await call('createInboundRouteFn')({ data: { forwardingTarget: previous, previous: null } })
    expect(mocks.setForwarding).toHaveBeenCalledWith({
      owningTeamId: 'team_1',
      previous: null,
      forwardingTarget: previous,
    })
    await call('createInboundRouteFn')({ data: { forwardingTarget, previous } })
    expect(mocks.setForwarding).toHaveBeenLastCalledWith({
      owningTeamId: 'team_1',
      previous,
      forwardingTarget,
    })
    expect(mocks.record).toHaveBeenLastCalledWith(AUTH, {
      event: 'email.inbound_forwarding.set',
      target,
      before: { forwardingTarget: previous },
      after: { forwardingTarget },
    })
    await call('clearInboundForwardingFn')({ data: { address: forwardingTarget } })
    expect(mocks.clearForwarding).toHaveBeenCalledWith('team_1', forwardingTarget)
    expect(mocks.record).toHaveBeenLastCalledWith(AUTH, {
      event: 'email.inbound_forwarding.cleared',
      target,
      before: { forwardingTarget },
    })
    expect(mocks.record).toHaveBeenCalledTimes(3)
  })

  it('leaves the audit trail unchanged when a selected address no longer exists', async () => {
    mocks.clearForwarding.mockRejectedValueOnce(new Error('Already changed'))
    await expect(
      call('clearInboundForwardingFn')({ data: { address: 'old@acme.example' } })
    ).rejects.toThrow('Already changed')
    expect(mocks.record).not.toHaveBeenCalled()
  })

  it('records forwarding being cleared, and nothing when there was none', async () => {
    mocks.clearForwarding.mockResolvedValueOnce(route).mockResolvedValueOnce(null)
    await call('clearInboundForwardingFn')()
    await call('clearInboundForwardingFn')()
    expect(mocks.record).toHaveBeenCalledTimes(1)
    expect(mocks.record).toHaveBeenCalledWith(AUTH, {
      event: 'email.inbound_forwarding.cleared',
      target: { type: 'channel_account', id: 'channel_account_2' },
    })
  })

  it('records a changed inbound trust level', async () => {
    mocks.updateTrust.mockResolvedValue(route)
    await call('updateInboundTrustFn')({ data: { inboundTrust: 'lenient' } })
    expect(mocks.record).toHaveBeenCalledTimes(1)
    expect(mocks.record).toHaveBeenCalledWith(AUTH, {
      event: 'email.inbound_trust.changed',
      target: { type: 'channel_account', id: 'channel_account_2' },
      after: { inboundTrust: 'lenient' },
    })
  })
})

describe('a test email', () => {
  it('writes no audit row: it changes no setting', async () => {
    mocks.sendTest.mockResolvedValue({ ok: true })
    await call('sendTestEmailFn')({ data: { addressId: 'channel_account_1' } })
    expect(mocks.sendTest).toHaveBeenCalledTimes(1)
    expect(mocks.record).not.toHaveBeenCalled()
  })
})
