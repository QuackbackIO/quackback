/**
 * Server functions for macros (support platform §4.6): the admin manager's CRUD
 * and the composer's read + apply. Authoring reuses conversation.manage (the
 * gate the old canned replies used); reading + applying reuses
 * conversation.reply. No new permission keys.
 */
import { z } from 'zod'
import { createServerFn } from '@tanstack/react-start'
import type { MacroId, ConversationId } from '@quackback/ids'
import { requireAuth } from './auth-helpers'
import { requireVisibleConversation } from './conversation-access'
import { PERMISSIONS } from '@/lib/shared/permissions'
import {
  listMacros,
  getMacro,
  createMacro,
  updateMacro,
  deleteMacro,
  buildMacroContext,
  renderMacro,
  applyMacroActions,
} from '@/lib/server/domains/macros'

import { listMacrosSchema, createMacroSchema, updateMacroSchema } from '@/lib/shared/schemas/macros'

const deleteMacroSchema = z.object({ id: z.string() })

const applyMacroSchema = z.object({ conversationId: z.string(), macroId: z.string() })

/** All macros (manager) or the ones a surface offers (composer picker). */
export const listMacrosFn = createServerFn({ method: 'GET' })
  .validator(listMacrosSchema)
  .handler(async ({ data }) => {
    await requireAuth({ permission: PERMISSIONS.CONVERSATION_REPLY })
    return { macros: await listMacros(data?.surface) }
  })

export const createMacroFn = createServerFn({ method: 'POST' })
  .validator(createMacroSchema)
  .handler(async ({ data }) => {
    const ctx = await requireAuth({ permission: PERMISSIONS.CONVERSATION_MANAGE })
    return createMacro({
      name: data.name.trim(),
      body: data.body,
      scope: data.scope,
      actions: data.actions,
      createdByPrincipalId: ctx.principal.id,
    })
  })

export const updateMacroFn = createServerFn({ method: 'POST' })
  .validator(updateMacroSchema)
  .handler(async ({ data }) => {
    await requireAuth({ permission: PERMISSIONS.CONVERSATION_MANAGE })
    return updateMacro(data.id as MacroId, {
      name: data.name?.trim(),
      body: data.body,
      scope: data.scope,
      actions: data.actions,
    })
  })

export const deleteMacroFn = createServerFn({ method: 'POST' })
  .validator(deleteMacroSchema)
  .handler(async ({ data }) => {
    await requireAuth({ permission: PERMISSIONS.CONVERSATION_MANAGE })
    await deleteMacro(data.id as MacroId)
    return { id: data.id as MacroId }
  })

/**
 * Render a macro against a live conversation and run its bundled actions. The
 * composer inserts the returned body; actions are applied here (on use, not on
 * send) and their labels come back for the confirmation toast.
 */
export const applyMacroFn = createServerFn({ method: 'POST' })
  .validator(applyMacroSchema)
  .handler(async ({ data }) => {
    const ctx = await requireAuth({ permission: PERMISSIONS.CONVERSATION_REPLY })
    const conversationId = data.conversationId as ConversationId
    // The conversation first: the render below reads it before
    // applyMacroActions runs its own check, so a hidden one must answer
    // NotFound before anything is read.
    const { actor } = await requireVisibleConversation(ctx, conversationId)
    // Independent reads: fetch the macro and build the render context together.
    const [macro, context] = await Promise.all([
      getMacro(data.macroId as MacroId),
      buildMacroContext(conversationId),
    ])
    const body = renderMacro(macro.body, context)
    const applied = await applyMacroActions(conversationId, macro.actions, actor)
    return { body, applied }
  })
