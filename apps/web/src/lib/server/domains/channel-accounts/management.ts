/** Shared workspace email configuration, sending identity checks and audit payloads. */
import type { AdminChange } from '@/lib/server/audit/admin-change'
import type { ProductSenderSurface } from '@/lib/shared/email-sending-permissions'
import { ValidationError, ConflictError, ServiceUnavailableError } from '@/lib/shared/errors'
import type { ChannelAccountId, SendingDomainId, TeamId, UserId } from '@quackback/ids'
import { EMAIL_SENDER_SURFACES } from '@/lib/server/db'
import { bareAddress } from '@quackback/email/ses'
import { namedAddress } from '@quackback/email/named-address'
import { forwardingAddresses } from './inbound-addresses'
import {
  previewInboundSenders,
  resolveSender,
} from '@/lib/server/domains/channel-accounts/sender-resolver'
import {
  defaultTeamId,
  getInboundRoute,
  getChannelAccount,
  getSendingDomain,
  listChannelAccounts,
  listSendingDomains,
  setInboundForwardingTarget,
  deleteSendingDomain,
  updateInboundTrust,
  clearInboundForwarding,
  updateSendingAddressName as renameAddress,
} from '@/lib/server/domains/channel-accounts/channel-account.service'
import {
  getEmailSenders,
  setEmailSender,
  type EmailSenderSurface,
} from '@/lib/server/domains/channel-accounts/email-senders'
import {
  isSendingIdentityPermitted,
  sendingIdentityContext,
} from '@/lib/server/domains/channel-accounts/outbound-identity'
import { platformInboxAddress } from '@/lib/server/domains/conversation/conversation.email-channel'
import { currentMailSlug } from '@/lib/server/domains/conversation/conversation.mail-slug'
import {
  SendingDomainRefusedError,
  restartSendingDomainChecks,
} from '@/lib/server/domains/channel-accounts/sending-identity'

import {
  addSendingAddress,
  removeSendingAddress,
  sendTestEmail,
  addressModeFor,
} from '@/lib/server/domains/channel-accounts/sending-address'
import {
  domainActionFailure,
  domainActionMessage,
  isDomainActionRefusal,
  type DomainAction,
} from '@/lib/server/domains/channel-accounts/domain-action-message'
import { sesTenantPausedNotice } from '@/lib/server/domains/channel-accounts/ses-tenant-status'
import { enqueueSesTenantReconcile } from '@/lib/server/domains/channel-accounts/ses-tenant-queue'
import { logger } from '@/lib/server/logger'
import {
  type EmailSendersDTO,
  type WorkflowRecipientDTO,
  type EmailChannelConfigDTO,
  toAccount,
  toDomain,
} from './management-dto'
export {
  type DnsRecordCheckDTO,
  type DnsRecordDTO,
  type ChannelAccountDTO,
  type SendingAddressDTO,
  type SendingDomainPreflightDTO,
  type SendingDomainDTO,
  type EmailSenderChoiceDTO,
  type EmailSendersDTO,
  type WorkflowRecipientDTO,
  type ForwardingAddressDTO,
  type EmailChannelConfigDTO,
} from './management-dto'

const log = logger.child({ component: 'channel-accounts-fn' })

/**
 * Run a sending-domain action, replacing its failure with the sentence a person
 * may read (see `domain-action-message.ts`).
 *
 * The cause is kept even though only the message crosses the wire, and anything
 * that is not one of our own refusals is logged here with it: the provider's
 * own text is read in the server log, by the operator who can act on it.
 */
async function withDomainActionMessage<T>(action: DomainAction, run: () => Promise<T>): Promise<T> {
  try {
    return await run()
  } catch (error) {
    if (!isDomainActionRefusal(error)) {
      log.error({ err: error, action }, 'sending domain action failed')
      // The values cross with the code, so the page words the failure itself.
      throw Object.assign(
        new ServiceUnavailableError(
          'SENDING_DOMAIN_ACTION_FAILED',
          domainActionMessage(error, action),
          error
        ),
        { values: domainActionFailure(error, action) }
      )
    }
    throw new ValidationError(
      'SENDING_DOMAIN_ACTION_REFUSED',
      domainActionMessage(error, action),
      error
    )
  }
}

/**
 * The From a workspace's mail carries on the platform address, as an inbox
 * shows it: the send point's own decision, so a page never names it differently.
 */
async function platformFromFor(workspaceName: string | null | undefined): Promise<string | null> {
  const { platformFromPreview } = await import('@quackback/email')
  return platformFromPreview(workspaceName)
}

async function requireDefaultTeam(): Promise<TeamId> {
  const teamId = await defaultTeamId()
  if (!teamId)
    throw new ConflictError(
      'EMAIL_DEFAULT_TEAM_MISSING',
      'No default team is configured for email.'
    )
  return teamId
}

type Audit = (change: AdminChange) => Promise<void>
export async function getEmailChannelConfig(): Promise<
  Omit<EmailChannelConfigDTO, 'forwardingAddresses'> & {
    forwardingAddresses: WorkflowRecipientDTO[]
  }
> {
  const platformAddress = platformInboxAddress(currentMailSlug())
  // One read of the guard's context answers every "may this be sent as"
  // question on the page. The pure rule, not the send-time check: a page
  // read is not a refused send, and must not log one.
  const { requireSettingsCached } = await import('@/lib/server/domains/settings/settings.helpers')
  const [guard, sendingPaused, teamId, settingsRow, choices] = await Promise.all([
    sendingIdentityContext(),
    sesTenantPausedNotice(),
    defaultTeamId(),
    requireSettingsCached(),
    getEmailSenders(),
  ])
  const addressMode = addressModeFor(guard)
  const workspaceName = settingsRow.name
  const defaultFrom = await platformFromFor(workspaceName)
  const senders = Object.fromEntries(
    EMAIL_SENDER_SURFACES.map((surface) => {
      const choice = choices.get(surface)
      return [
        surface,
        !choice
          ? null
          : choice.mode === 'inbox'
            ? {
                mode: 'inbox' as const,
                ...(choice.account ? { fallbackId: choice.account.id } : {}),
              }
            : { mode: 'address' as const, id: choice.account.id },
      ]
    })
  ) as EmailSendersDTO
  if (!teamId) {
    return {
      workspaceName,
      senders,
      forwardingTargetPermitted: null,
      forwardingAddresses: [],
      inboundRoute: null,
      sendingAddresses: [],
      domains: [],
      platformAddress,
      addressMode,
      defaultFrom,
      sendingPaused,
    }
  }
  const [inbound, accounts, domains] = await Promise.all([
    getInboundRoute(teamId),
    listChannelAccounts(teamId),
    listSendingDomains(teamId),
  ])
  const forwardingTarget = inbound?.config?.forwardingTarget ?? null
  const addresses = await forwardingAddresses(inbound)
  const recipients = previewInboundSenders({
    addresses,
    platformAddress,
    forwardingAddress: inbound?.address ?? forwardingTarget,
    defaultFrom,
    choices,
    guard,
    paused: !!sendingPaused,
  })
  return {
    forwardingAddresses: recipients,
    workspaceName,
    senders,
    forwardingTargetPermitted: forwardingTarget
      ? isSendingIdentityPermitted(forwardingTarget, guard)
      : null,
    inboundRoute: inbound ? toAccount(inbound, domains) : null,
    sendingAddresses: accounts
      .filter((a) => a.role === 'sending')
      .map((a) => ({
        ...toAccount(a, domains),
        sendable: a.address ? isSendingIdentityPermitted(a.address, guard) : false,
      })),
    domains: domains.map(toDomain),
    platformAddress,
    addressMode,
    defaultFrom,
    sendingPaused,
  }
}

/** Only routing addresses and effective senders belong in the rule editor. */
export async function getWorkflowRecipients(input: {
  platformAddress: string | null
  addresses: string[]
  forwardingAddress: string | null
}): Promise<WorkflowRecipientDTO[]> {
  const { platformAddress, addresses, forwardingAddress } = input
  if (!addresses.length) return []
  const [guard, choices, paused, defaultFrom] = await Promise.all([
    sendingIdentityContext(),
    getEmailSenders(),
    sesTenantPausedNotice(),
    platformFromFor(null),
  ])
  return previewInboundSenders({
    addresses,
    platformAddress,
    forwardingAddress,
    defaultFrom,
    choices,
    guard,
    paused: !!paused,
  })
}

export async function createInboundRoute(
  data: { forwardingTarget: string; previous?: string; add?: boolean },
  audit: Audit
) {
  const teamId = await requireDefaultTeam()
  // Sets the forwarding address ON the workspace's one inbound route, which by
  // now may already exist as the platform default. Adding forwarding is a
  // widening, so nothing the route already answered for is given up.
  const route = await setInboundForwardingTarget({
    owningTeamId: teamId,
    forwardingTarget: data.forwardingTarget,
    previous: data.add ? null : data.previous,
  })

  await audit({
    event: 'email.inbound_forwarding.set',
    ...(data.previous ? { before: { forwardingTarget: data.previous } } : {}),
    target: { type: 'channel_account', id: route.id },
    after: { forwardingTarget: data.forwardingTarget },
  })
  return toAccount(route)
}

export async function createSendingAddress(
  data: { address: string; senderName?: string | null },
  audit: Audit
) {
  const teamId = await requireDefaultTeam()
  // On a shared server the address has to be on a Verified domain, and that
  // refusal comes back as a value the dialog shows. An accepted address
  // brings its sending domain with it and sends from the default until that
  // is live; the send guard reads the domain, so a pending address claims
  // nothing. See `sending-address.ts`.
  return withDomainActionMessage('address', async () => {
    const result = await addSendingAddress({
      owningTeamId: teamId,
      address: data.address,
      senderName: data.senderName ?? null,
    })
    if (!result.ok) return result
    const added = result.account
    // A workspace's first address becomes its default sender, which is the
    // one time adding an address changes what email sends from: the page
    // says so.
    const madeDefault = (await getEmailSenders()).get('default')?.account?.id === added.id

    await audit({
      event: 'email.sending_address.added',
      target: { type: 'channel_account', id: added.id },
      after: { address: added.address, senderName: data.senderName ?? null },
      metadata: { madeDefault },
    })
    return { ok: true as const, ...toAccount(added), madeDefault }
  })
}

export async function updateSendingAddressName(
  data: { id: string; senderName?: string | null },
  audit: Audit
) {
  const renamed = await renameAddress({
    id: data.id as ChannelAccountId,
    senderName: data.senderName ?? null,
  })

  await audit({
    event: 'email.sending_address.renamed',
    target: { type: 'channel_account', id: data.id },
    after: { address: renamed.address, senderName: data.senderName ?? null },
  })
  return toAccount(renamed)
}

export async function setSenderChoice(
  data: {
    surface: EmailSenderSurface
    choice: { mode: 'address'; id: string } | { mode: 'inbox' } | null
  },
  audit: Audit
) {
  const { choice } = data
  await setEmailSender(
    data.surface,
    !choice
      ? null
      : choice.mode === 'inbox'
        ? { mode: 'inbox' }
        : { mode: 'address', channelAccountId: choice.id as ChannelAccountId }
  )

  await audit({
    event: 'email.sender.changed',
    target: { type: 'settings' },
    after: {
      surface: data.surface,
      mode: choice?.mode ?? 'default',
      channelAccountId: choice?.mode === 'address' ? choice.id : null,
    },
  })
  return { surface: data.surface }
}

export async function getSurfaceSender(data: { surface: ProductSenderSurface }) {
  const { requireSettingsCached } = await import('@/lib/server/domains/settings/settings.helpers')
  const [settingsRow, resolved] = await Promise.all([
    requireSettingsCached(),
    resolveSender({ surface: data.surface, preview: true }),
  ])
  const workspaceName = settingsRow.name?.trim()
  if (!resolved) return { from: await platformFromFor(workspaceName) }
  return {
    from: namedAddress(resolved.senderName?.trim() || workspaceName, bareAddress(resolved.from)),
  }
}

export async function restartDomainChecks(data: { id: string }, audit: Audit) {
  // "Verify": a fresh 72 hour window of automatic checks, and one check
  // now, for a domain whose window ran out before its records appeared.
  return withDomainActionMessage('verify', async () => {
    const refreshed = await restartSendingDomainChecks(data.id as SendingDomainId)
    if (!refreshed) throw new SendingDomainRefusedError('That sending domain no longer exists.')

    await audit({
      event: 'email.sending_domain.check_restarted',
      target: { type: 'sending_domain', id: data.id },
      metadata: { domain: refreshed.domain },
    })
    return toDomain(refreshed)
  })
}

export async function removeDomain(data: { id: string }, audit: Audit) {
  // Removes our row and the plan slot it held. The identity on the shared
  // provider account is deliberately left for an operator to reap; see
  // `deleteSendingDomain` for why nothing here is allowed to delete one.
  const removed = await getSendingDomain(data.id as SendingDomainId)
  await withDomainActionMessage('remove', async () => {
    await deleteSendingDomain(data.id as SendingDomainId)
  })
  // Releases the domain's identity from the workspace's provider tenant,
  // unless another row here still uses it. Off the request path; a no-op
  // when tenants are off.
  await enqueueSesTenantReconcile('sending-domain-removed')
  // A domain already gone is no change.
  if (removed) {
    await audit({
      event: 'email.sending_domain.removed',
      target: { type: 'sending_domain', id: data.id },
      before: { domain: removed.domain },
    })
  }
  return { id: data.id }
}

export async function setTrust(data: { inboundTrust: 'strict' | 'lenient' }, audit: Audit) {
  const teamId = await requireDefaultTeam()
  const route = await updateInboundTrust({
    owningTeamId: teamId,
    inboundTrust: data.inboundTrust,
  })

  await audit({
    event: 'email.inbound_trust.changed',
    target: { type: 'channel_account', id: route.id },
    after: { inboundTrust: data.inboundTrust },
  })
  return toAccount(route)
}

export async function clearForwarding(audit: Audit, address?: string) {
  const teamId = await requireDefaultTeam()
  const row = await clearInboundForwarding(teamId, address)
  if (row) {
    await audit({
      event: 'email.inbound_forwarding.cleared',
      ...(address ? { before: { forwardingTarget: address } } : {}),
      target: { type: 'channel_account', id: row.id },
    })
  }
  return row ? toAccount(row) : null
}

export async function removeAddress(data: { id: string }, audit: Audit) {
  // The domain the last address on it was using, so the page can offer to
  // remove that too and free its plan slot.
  const removed = await getChannelAccount(data.id as ChannelAccountId)
  const { lastOnDomain } = await removeSendingAddress(data.id as ChannelAccountId)
  // An address already gone is no change.
  if (removed) {
    await audit({
      event: 'email.sending_address.removed',
      target: { type: 'channel_account', id: data.id },
      before: { address: removed.address, senderName: removed.senderName },
    })
  }
  return { id: data.id, lastOnDomain }
}

export async function testAddress(data: { addressId: string }, user: { id: UserId }) {
  // To the person asking and nobody else: the recipient is their own
  // account address, never something the request names.
  const { requireSettingsCached } = await import('@/lib/server/domains/settings/settings.helpers')
  const workspaceName = (await requireSettingsCached()).name
  return withDomainActionMessage('test', () =>
    sendTestEmail({
      addressId: data.addressId as ChannelAccountId,
      userId: user.id,
      workspaceName,
    })
  )
}
