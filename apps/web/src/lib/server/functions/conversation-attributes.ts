/**
 * Server functions for conversation attribute definitions + values. Reading
 * the registry needs conversation.view or a visible ticket for its live fields;
 * defining/archiving needs conversation.manage; writing a VALUE onto a
 * conversation or ticket always records src 'teammate' (workflow/AI writers
 * call the domain writer directly). The required permission depends on the
 * target (conversation.set_attributes vs ticket.set_status), so that gate is
 * bare and asserted per-branch — see setConversationAttributeValueFn.
 */
import {
  createAttributeSchema,
  updateAttributeSchema,
  previewAttributeDetectionSchema,
  draftAttributeDescriptionsSchema,
  attributeValueCountsSchema,
} from '@/lib/shared/schemas/conversation-attributes'
import { z } from 'zod'
import { createServerFn } from '@tanstack/react-start'
import { isValidTypeId } from '@quackback/ids'
import type { ConversationAttributeId, ConversationId, TicketId } from '@quackback/ids'
import { requireAuth, assertPermission, policyActorFromAuth } from './auth-helpers'
import { requireVisibleConversation } from './conversation-access'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { ValidationError } from '@/lib/shared/errors'
import { attributeFieldId } from '@/lib/shared/workflows/fields'
import {
  listConversationAttributes,
  createConversationAttribute,
  updateConversationAttribute,
  archiveConversationAttribute,
  restoreConversationAttribute,
} from '@/lib/server/domains/conversation-attributes/conversation-attribute.service'
import {
  setConversationAttribute,
  type SetAttributeTarget,
} from '@/lib/server/domains/conversation-attributes/set-attribute.service'
import { previewAttribute } from '@/lib/server/domains/conversation-attributes/attribute-preview-input'
import { draftAttributeDescriptions } from '@/lib/server/domains/conversation-attributes/attribute-description-draft.service'
import { attributeValueCounts } from '@/lib/server/domains/conversation-attributes/attribute-value-counts.service'

const listAttributesSchema = z.object({ includeArchived: z.boolean().optional() }).optional()

const attributeIdSchema = z.object({ id: z.string().min(1) })

const setAttributeValueSchema = z
  .object({
    conversationId: z.string().min(1).optional(),
    ticketId: z.string().min(1).optional(),
    key: z.string().min(1).max(64),
    // Typed validation happens against the definition in the domain writer.
    value: z.unknown(),
  })
  .refine((d) => Boolean(d.conversationId) !== Boolean(d.ticketId), {
    message: 'Provide exactly one of conversationId or ticketId',
  })

/** Definitions for pickers + the inbox panel (non-archived by default). */
export const listConversationAttributesFn = createServerFn({ method: 'GET' })
  .validator(listAttributesSchema)
  .handler(async ({ data }) => {
    await requireAuth({ permission: PERMISSIONS.CONVERSATION_VIEW })
    return listConversationAttributes({ includeArchived: data?.includeArchived })
  })

export const listTicketAttributeDefinitionsFn = createServerFn({ method: 'GET' })
  .validator(z.object({ ticketId: z.string().min(1) }))
  .handler(async ({ data }) => {
    const ctx = await requireAuth({ permission: PERMISSIONS.TICKET_VIEW })
    if (!isValidTypeId(data.ticketId, 'ticket')) {
      throw new ValidationError('VALIDATION_ERROR', 'Invalid ticket id')
    }
    const { assertTicketVisible } = await import('@/lib/server/domains/tickets/ticket.service')
    await assertTicketVisible(data.ticketId as TicketId, await policyActorFromAuth(ctx))
    return listConversationAttributes()
  })

export const setTicketFieldValueFn = createServerFn({ method: 'POST' })
  .validator(
    z.object({
      ticketId: z.string().min(1),
      key: z.string().min(1).max(64),
      value: z.union([z.string(), z.number(), z.boolean(), z.null()]),
    })
  )
  .handler(async ({ data }) => {
    const ctx = await requireAuth({ permission: PERMISSIONS.TICKET_SET_STATUS })
    if (!isValidTypeId(data.ticketId, 'ticket')) {
      throw new ValidationError('VALIDATION_ERROR', 'Invalid ticket id')
    }
    const { setTicketFieldValue } =
      await import('@/lib/server/domains/tickets/ticket-field.service')
    return setTicketFieldValue(
      data.ticketId as TicketId,
      data.key,
      data.value,
      await policyActorFromAuth(ctx)
    )
  })

export const createConversationAttributeFn = createServerFn({ method: 'POST' })
  .validator(createAttributeSchema)
  .handler(async ({ data }) => {
    await requireAuth({ permission: PERMISSIONS.CONVERSATION_MANAGE })
    return createConversationAttribute(data)
  })

export const updateConversationAttributeFn = createServerFn({ method: 'POST' })
  .validator(updateAttributeSchema)
  .handler(async ({ data }) => {
    await requireAuth({ permission: PERMISSIONS.CONVERSATION_MANAGE })
    const { id, ...input } = data
    return updateConversationAttribute(id as ConversationAttributeId, input)
  })

/** What uses an attribute, read before archiving it. */
export const conversationAttributeUsageFn = createServerFn({ method: 'GET' })
  .validator(z.object({ key: z.string().min(1).max(100) }))
  .handler(async ({ data }) => {
    const ctx = await requireAuth({ permission: PERMISSIONS.CONVERSATION_MANAGE })
    const { fieldUsage } = await import('@/lib/server/domains/workflows/workflow-field-usage')
    return fieldUsage([attributeFieldId(data.key)], {
      principalId: ctx.principal.id,
      permissions: ctx.permissions,
    })
  })

export const archiveConversationAttributeFn = createServerFn({ method: 'POST' })
  .validator(attributeIdSchema)
  .handler(async ({ data }) => {
    await requireAuth({ permission: PERMISSIONS.CONVERSATION_MANAGE })
    return archiveConversationAttribute(data.id as ConversationAttributeId)
  })

export const restoreConversationAttributeFn = createServerFn({ method: 'POST' })
  .validator(attributeIdSchema)
  .handler(async ({ data }) => {
    await requireAuth({ permission: PERMISSIONS.CONVERSATION_MANAGE })
    return restoreConversationAttribute(data.id as ConversationAttributeId)
  })

/**
 * Teammate inline edit from the inbox panel: one attribute value, on a
 * conversation or a ticket (unified inbox §3.5). The permission required
 * depends on the target, so the gate is bare and the per-target permission is
 * asserted at runtime instead of declared statically (mirrors
 * bulkUpdateConversationsFn's action-dependent gate; the closed set is
 * declared in the authz-matrix classifications). There is no dedicated
 * ticket-attribute permission in the catalogue, so a ticket target gates on
 * ticket.set_status — the closest lifecycle verb, the same precedent
 * softDeleteTicket uses for the same reason.
 */
export const setConversationAttributeValueFn = createServerFn({ method: 'POST' })
  .validator(setAttributeValueSchema)
  .handler(async ({ data }) => {
    const ctx = await requireAuth()
    let target: SetAttributeTarget
    if (data.conversationId) {
      if (!isValidTypeId(data.conversationId, 'conversation')) {
        throw new ValidationError('VALIDATION_ERROR', 'Invalid conversation id')
      }
      assertPermission(ctx, PERMISSIONS.CONVERSATION_SET_ATTRIBUTES)
      // A conversation outside the caller's view is NotFound, never written.
      await requireVisibleConversation(ctx, data.conversationId as ConversationId)
      target = { conversationId: data.conversationId as ConversationId }
    } else {
      if (!data.ticketId || !isValidTypeId(data.ticketId, 'ticket')) {
        throw new ValidationError('VALIDATION_ERROR', 'Invalid ticket id')
      }
      assertPermission(ctx, PERMISSIONS.TICKET_SET_STATUS)
      // A ticket outside the caller's view is NotFound, never written.
      const actor = await policyActorFromAuth(ctx)
      const { assertTicketVisible } = await import('@/lib/server/domains/tickets/ticket.service')
      await assertTicketVisible(data.ticketId as TicketId, actor)
      target = { ticketId: data.ticketId as TicketId }
    }

    const customAttributes = await setConversationAttribute(
      target,
      data.key,
      data.value ?? null,
      'teammate',
      await policyActorFromAuth(ctx)
    )
    return { customAttributes }
  })

export const previewAttributeDetectionFn = createServerFn({ method: 'POST' })
  .validator(previewAttributeDetectionSchema)
  .handler(async ({ data }) => {
    await requireAuth({ permission: PERMISSIONS.CONVERSATION_MANAGE })
    // New (not-yet-saved) options have no id; a positional placeholder is
    // fine here since it's only ever used within this one ephemeral call,
    // never persisted or compared across requests.
    return previewAttribute(data)
  })

export const draftAttributeDescriptionsFn = createServerFn({ method: 'POST' })
  .validator(draftAttributeDescriptionsSchema)
  .handler(async ({ data }) => {
    await requireAuth({ permission: PERMISSIONS.CONVERSATION_MANAGE })
    return await draftAttributeDescriptions(data)
  })

export const attributeValueCountsFn = createServerFn({ method: 'GET' })
  .validator(attributeValueCountsSchema)
  .handler(async ({ data }) => {
    const ctx = await requireAuth({ permission: PERMISSIONS.CONVERSATION_VIEW })
    return await attributeValueCounts(data, await policyActorFromAuth(ctx))
  })
