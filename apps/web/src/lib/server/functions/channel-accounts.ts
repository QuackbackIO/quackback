/** Workspace email settings. Reuse the same checks, return shapes and audit metadata as REST. */
import { z } from 'zod'
import { createServerFn } from '@tanstack/react-start'
import { db, EMAIL_SENDER_SURFACES } from '@/lib/server/db'
import { assertAnyPermission, requireAuth, type AuthContext } from './auth-helpers'
import { inboundAddressRules } from '@/lib/shared/workflows/inbound-address'
import { canOpenSettingsPage } from '@/lib/shared/settings-page-access'
import { PERMISSIONS } from '@/lib/shared/permissions'
import {
  PRODUCT_SENDER_SURFACES,
  SUPPORT_SENDER_PERMISSIONS,
  SURFACE_SENDER_READ_PERMISSIONS,
} from '@/lib/shared/email-sending-permissions'
import type {
  ForwardingAddressDTO,
  EmailChannelConfigDTO,
  WorkflowRecipientDTO,
} from '@/lib/server/domains/channel-accounts/management'
export type {
  DnsRecordCheckDTO,
  DnsRecordDTO,
  ChannelAccountDTO,
  SendingAddressDTO,
  SendingDomainPreflightDTO,
  SendingDomainDTO,
  EmailSenderChoiceDTO,
  EmailSendersDTO,
  EmailChannelConfigDTO,
  WorkflowRecipientDTO,
  ForwardingAddressDTO,
} from '@/lib/server/domains/channel-accounts/management'

export const getEmailChannelConfigFn = createServerFn({ method: 'GET' }).handler(
  async (): Promise<EmailChannelConfigDTO> => {
    // Read by the workspace Email page and the support inbox page alike.
    const auth = await requireAuth()
    assertAnyPermission(auth, SUPPORT_SENDER_PERMISSIONS)
    const { getEmailChannelConfig } =
      await import('@/lib/server/domains/channel-accounts/management')
    const config = await getEmailChannelConfig()
    // Workflow names belong only on the dashboard and require separate access.
    const references = new Map<string, ForwardingAddressDTO['workflows']>()
    if (
      config.forwardingAddresses.length &&
      canOpenSettingsPage(auth.permissions, '/admin/settings/workflows')
    ) {
      const { listWorkflows } = await import('@/lib/server/domains/workflows/workflow.service')
      for (const workflow of await listWorkflows()) {
        const { id, name, status } = workflow
        for (const address of inboundAddressRules(workflow).addresses) {
          const links = references.get(address) ?? []
          links.push({ id, name, status })
          references.set(address, links)
        }
      }
    }
    return {
      ...config,
      forwardingAddresses: config.forwardingAddresses.map((recipient) => ({
        ...recipient,
        workflows: references.get(recipient.address) ?? [],
      })),
    }
  }
)

export const workflowRecipientsFn = createServerFn({ method: 'GET' }).handler(
  async (): Promise<WorkflowRecipientDTO[]> => {
    await requireAuth({ permission: PERMISSIONS.ROUTING_MANAGE })
    const { getWorkflowRecipients } =
      await import('@/lib/server/domains/channel-accounts/management')
    const { routingAddresses } = await import('@/lib/server/domains/workflows/email-routing')
    return getWorkflowRecipients(await routingAddresses(db))
  }
)

const inboundAddress = z.string().trim().max(254).email().toLowerCase()
export const createInboundRouteFn = createServerFn({ method: 'POST' })
  .validator(
    z.object({ forwardingTarget: inboundAddress, previous: inboundAddress.nullable().optional() })
  )
  .handler(async ({ data }) => {
    const auth = await requireAuth({ permission: PERMISSIONS.CHANNEL_ACCOUNT_MANAGE })
    const { createInboundRoute } = await import('@/lib/server/domains/channel-accounts/management')
    const { recordAdminChange } = await import('@/lib/server/audit/admin-change')
    // In the dashboard, null selects the add form. An omitted previous
    // address keeps the existing first-address behavior.
    return createInboundRoute(
      data.previous === null
        ? { forwardingTarget: data.forwardingTarget, add: true }
        : { forwardingTarget: data.forwardingTarget, previous: data.previous },
      (change) => recordAdminChange(auth, change)
    )
  })

/** A sender name as typed; blank means the workspace name. */
const senderNameSchema = z.string().max(100).nullable().optional()

export const createSendingAddressFn = createServerFn({ method: 'POST' })
  .validator(z.object({ address: z.string().email(), senderName: senderNameSchema }))
  .handler(async ({ data }) => {
    const auth = await requireAuth({ permission: PERMISSIONS.SETTINGS_MANAGE })
    const { createSendingAddress } =
      await import('@/lib/server/domains/channel-accounts/management')
    const { recordAdminChange } = await import('@/lib/server/audit/admin-change')
    return createSendingAddress(data, (change) => recordAdminChange(auth, change))
  })

export const updateSendingAddressNameFn = createServerFn({ method: 'POST' })
  .validator(z.object({ id: z.string(), senderName: senderNameSchema }))
  .handler(async ({ data }) => {
    const auth = await requireAuth({ permission: PERMISSIONS.SETTINGS_MANAGE })
    const { updateSendingAddressName } =
      await import('@/lib/server/domains/channel-accounts/management')
    const { recordAdminChange } = await import('@/lib/server/audit/admin-change')
    return updateSendingAddressName(data, (change) => recordAdminChange(auth, change))
  })

export const setEmailSenderFn = createServerFn({ method: 'POST' })
  .validator(
    z.object({
      surface: z.enum(EMAIL_SENDER_SURFACES),
      choice: z
        .discriminatedUnion('mode', [
          z.object({ mode: z.literal('address'), id: z.string() }),
          z.object({ mode: z.literal('inbox') }),
        ])
        .nullable(),
    })
  )
  .handler(async ({ data }) => {
    // A support lead chooses where support replies come from; every other
    // sender is a workspace setting (EMAIL_SENDING_PERMISSION, written out so
    // the authorization scan can read it).
    let auth: AuthContext
    if (data.surface === 'support') {
      auth = await requireAuth()
      assertAnyPermission(auth, SUPPORT_SENDER_PERMISSIONS)
    } else auth = await requireAuth({ permission: PERMISSIONS.SETTINGS_MANAGE })
    const { setSenderChoice } = await import('@/lib/server/domains/channel-accounts/management')
    const { recordAdminChange } = await import('@/lib/server/audit/admin-change')
    return setSenderChoice(data, (change) => recordAdminChange(auth, change))
  })

/**
 * The From a kind of email goes out under right now, as an inbox shows it, for
 * the settings page of the product that sends it. Not for a conversation: a
 * thread keeps its own sender (see `resolveSender`).
 */
export const getSurfaceSenderFn = createServerFn({ method: 'GET' })
  .validator(z.object({ surface: z.enum(PRODUCT_SENDER_SURFACES) }))
  .handler(async ({ data }): Promise<{ from: string | null }> => {
    assertAnyPermission(await requireAuth(), SURFACE_SENDER_READ_PERMISSIONS[data.surface])
    const { getSurfaceSender } = await import('@/lib/server/domains/channel-accounts/management')
    return getSurfaceSender(data)
  })

export const restartSendingDomainChecksFn = createServerFn({ method: 'POST' })
  .validator(z.object({ id: z.string() }))
  .handler(async ({ data }) => {
    const auth = await requireAuth({ permission: PERMISSIONS.SETTINGS_MANAGE })
    const { restartDomainChecks } = await import('@/lib/server/domains/channel-accounts/management')
    const { recordAdminChange } = await import('@/lib/server/audit/admin-change')
    return restartDomainChecks(data, (change) => recordAdminChange(auth, change))
  })

export const deleteSendingDomainFn = createServerFn({ method: 'POST' })
  .validator(z.object({ id: z.string() }))
  .handler(async ({ data }) => {
    const auth = await requireAuth({ permission: PERMISSIONS.SETTINGS_MANAGE })
    const { removeDomain } = await import('@/lib/server/domains/channel-accounts/management')
    const { recordAdminChange } = await import('@/lib/server/audit/admin-change')
    return removeDomain(data, (change) => recordAdminChange(auth, change))
  })

export const updateInboundTrustFn = createServerFn({ method: 'POST' })
  .validator(z.object({ inboundTrust: z.enum(['strict', 'lenient']) }))
  .handler(async ({ data }) => {
    const auth = await requireAuth({ permission: PERMISSIONS.CHANNEL_ACCOUNT_MANAGE })
    const { setTrust } = await import('@/lib/server/domains/channel-accounts/management')
    const { recordAdminChange } = await import('@/lib/server/audit/admin-change')
    return setTrust(data, (change) => recordAdminChange(auth, change))
  })

export const clearInboundForwardingFn = createServerFn({ method: 'POST' })
  .validator(z.object({ address: inboundAddress }).optional())
  .handler(async (input) => {
    const auth = await requireAuth({ permission: PERMISSIONS.CHANNEL_ACCOUNT_MANAGE })
    const { clearForwarding } = await import('@/lib/server/domains/channel-accounts/management')
    const { recordAdminChange } = await import('@/lib/server/audit/admin-change')
    return clearForwarding((change) => recordAdminChange(auth, change), input?.data?.address)
  })

export const deleteChannelAccountFn = createServerFn({ method: 'POST' })
  .validator(z.object({ id: z.string() }))
  .handler(async ({ data }) => {
    const auth = await requireAuth({ permission: PERMISSIONS.SETTINGS_MANAGE })
    const { removeAddress } = await import('@/lib/server/domains/channel-accounts/management')
    const { recordAdminChange } = await import('@/lib/server/audit/admin-change')
    return removeAddress(data, (change) => recordAdminChange(auth, change))
  })

export const sendTestEmailFn = createServerFn({ method: 'POST' })
  .validator(z.object({ addressId: z.string() }))
  .handler(async ({ data }) => {
    const { user } = await requireAuth({ permission: PERMISSIONS.SETTINGS_MANAGE })
    const { testAddress } = await import('@/lib/server/domains/channel-accounts/management')
    return testAddress(data, user)
  })

export const listRecentEmailLogFn = createServerFn({ method: 'GET' }).handler(async () => {
  await requireAuth({ permission: PERMISSIONS.CHANNEL_ACCOUNT_MANAGE })
  const { listRecentEmailLog } = await import('@/lib/server/email/email-log.query')
  return listRecentEmailLog(50)
})
