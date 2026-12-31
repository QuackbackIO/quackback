import type { z } from 'zod'
import type { ChannelAccountId, SendingDomainId } from '@quackback/ids'
import {
  ForbiddenError,
  RateLimitError,
  ValidationError,
  ServiceUnavailableError,
} from '@/lib/shared/errors'
import { SURFACE_SENDER_READ_PERMISSIONS } from '@/lib/shared/email-sending-permissions'
import { EMAIL_SWITCH_READ_PERMISSIONS } from '@/lib/shared/email-switch-permissions'
import { permissionsWithinScopes } from '@/lib/shared/api-key-scopes'
import { recordAuditEvent } from '@/lib/server/audit/log'
import type { AdminChange } from '@/lib/server/audit/admin-change'
import { listRecentEmailLog } from '@/lib/server/email/email-log.query'
import {
  renderEmailPreview,
  sendEmailTestToSelf,
  TEST_EMAILS_PER_HOUR,
} from '@/lib/server/email/email-preview'
import { incrementBucket } from '@/lib/server/utils/rate-bucket'
import * as service from '../channel-accounts/management'
import { profileRow } from './account'
import { apiKeyAuditActor, type ApiAuthContext } from './auth'
import { validatedQuery } from './query'
import { parseTypeId } from './validation'
import {
  emailPreview,
  surfaceQuery,
  type addressAdd,
  type addressRename,
  type senderSelection,
  type supportSelection,
  type forwarding,
  type trust,
  type emailTest,
} from './email-delivery-contract'

const audit = (auth: ApiAuthContext, headers: Headers) => async (change: AdminChange) => {
  await recordAuditEvent({ ...change, headers, actor: apiKeyAuditActor(auth) })
}
const accountId = (s: string) => parseTypeId<ChannelAccountId>(s, 'channel_account')
const domainId = (s: string) => parseTypeId<SendingDomainId>(s, 'sending_domain')
function account(row: service.ChannelAccountDTO) {
  const { config, ...data } = row
  return {
    ...data,
    forwardingTarget: typeof config.forwardingTarget === 'string' ? config.forwardingTarget : null,
  }
}

export async function configuration() {
  // List addresses only. Workflow references belong to the authorized dashboard view.
  const { sendingAddresses, inboundRoute, sendingPaused, forwardingAddresses, ...configuration } =
    await service.getEmailChannelConfig()
  return {
    ...configuration,
    forwardingAddresses: forwardingAddresses.map((row) => row.address),
    sendingPaused: !!sendingPaused,
    inboundRoute: inboundRoute && account(inboundRoute),
    sendingAddresses: sendingAddresses.map((address) => ({
      ...account(address),
      sendable: address.sendable,
    })),
  }
}
export function recentLog() {
  return listRecentEmailLog(50)
}
export function sender(auth: ApiAuthContext, url: URL) {
  const { surface } = validatedQuery(url, surfaceQuery)
  if (!SURFACE_SENDER_READ_PERMISSIONS[surface].some((p) => auth.permissions.has(p)))
    throw new ForbiddenError('FORBIDDEN', 'This product’s sender is unavailable to your role.')
  return service.getSurfaceSender({ surface })
}

async function viewer(auth: ApiAuthContext, write: boolean) {
  const who = await profileRow(auth)
  const permissions = write
    ? permissionsWithinScopes(auth.permissions, new Set(auth.apiKey.scopes ?? []))
    : auth.permissions
  if (!EMAIL_SWITCH_READ_PERMISSIONS.some((p) => permissions.has(p)))
    throw new ForbiddenError('FORBIDDEN', 'Email management permission required.')
  return {
    userId: who.userId,
    principalId: who.principalId,
    name: who.name,
    email: who.email,
    permissions: [...permissions],
  }
}
export async function preview(auth: ApiAuthContext, url: URL) {
  const input = validatedQuery(url, emailPreview)
  return renderEmailPreview(await viewer(auth, false), input)
}
export async function testTemplate(auth: ApiAuthContext, input: z.infer<typeof emailTest>) {
  const result = await sendEmailTestToSelf(await viewer(auth, true), input)
  if (result.ok) return result
  switch (result.code) {
    case 'FORBIDDEN':
      throw new ForbiddenError(
        'FORBIDDEN',
        'Your role and key need permission to change this email.'
      )
    case 'RATE_LIMITED':
      throw new RateLimitError(3600, 'Too many test messages.')
    case 'EMAIL_NOT_CONFIGURED':
      throw new ValidationError('VALIDATION_ERROR', 'Email is not configured.')
    case 'NO_ADDRESS':
      throw new ValidationError('VALIDATION_ERROR', 'Your account needs an email address.')
    case 'NOT_SENT':
      throw new ServiceUnavailableError('TEST_EMAIL_NOT_SENT', 'Could not send the test email.')
  }
}
export async function testAddress(auth: ApiAuthContext, raw: string) {
  const addressId = accountId(raw),
    who = await profileRow(auth)
  const { count } = await incrementBucket({
    key: 'email-address-test:' + who.principalId,
    windowSeconds: 3600,
  })
  if (count === null || count > TEST_EMAILS_PER_HOUR)
    throw new RateLimitError(3600, 'Too many test messages.')
  return service.testAddress({ addressId }, { id: who.userId })
}

export async function addAddress(
  auth: ApiAuthContext,
  input: z.infer<typeof addressAdd>,
  headers: Headers
) {
  const row = await service.createSendingAddress(input, audit(auth, headers))
  if (!row.ok) throw new ValidationError(row.code, row.message)
  return { ...account(row), madeDefault: row.madeDefault }
}
export async function renameAddress(
  auth: ApiAuthContext,
  raw: string,
  input: z.infer<typeof addressRename>,
  headers: Headers
) {
  return account(
    await service.updateSendingAddressName({ ...input, id: accountId(raw) }, audit(auth, headers))
  )
}
export function deleteAddress(auth: ApiAuthContext, raw: string, headers: Headers) {
  return service.removeAddress({ id: accountId(raw) }, audit(auth, headers))
}
export function chooseSender(
  auth: ApiAuthContext,
  input: z.infer<typeof senderSelection>,
  headers: Headers
) {
  const { surface, mode, addressId } = input
  const choice =
    mode === 'default'
      ? null
      : mode === 'inbox'
        ? ({ mode } as const)
        : ({ mode, id: accountId(addressId!) } as const)
  return service.setSenderChoice({ surface, choice }, audit(auth, headers))
}
export function chooseSupportSender(
  auth: ApiAuthContext,
  input: z.infer<typeof supportSelection>,
  headers: Headers
) {
  return chooseSender(auth, { surface: 'support', ...input }, headers)
}
export function verifyDomain(auth: ApiAuthContext, raw: string, headers: Headers) {
  return service.restartDomainChecks({ id: domainId(raw) }, audit(auth, headers))
}
export function deleteDomain(auth: ApiAuthContext, raw: string, headers: Headers) {
  return service.removeDomain({ id: domainId(raw) }, audit(auth, headers))
}
export async function setForwarding(
  auth: ApiAuthContext,
  input: z.infer<typeof forwarding>,
  headers: Headers
) {
  return account(await service.createInboundRoute(input, audit(auth, headers)))
}
export async function setTrust(
  auth: ApiAuthContext,
  input: z.infer<typeof trust>,
  headers: Headers
) {
  return account(await service.setTrust(input, audit(auth, headers)))
}
export async function clearForwarding(auth: ApiAuthContext, headers: Headers, address?: string) {
  const row = await service.clearForwarding(audit(auth, headers), address)
  return { route: row ? account(row) : null }
}
