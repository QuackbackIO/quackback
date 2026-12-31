import type { z } from 'zod'
import type { ConversationId, MacroId } from '@quackback/ids'
import {
  listMacros,
  createMacro,
  updateMacro,
  getMacro,
  deleteMacro,
  renderMacro,
  buildMacroContext,
  applyMacroActions,
  assertMacroActionsAllowed,
} from '@/lib/server/domains/macros'
import { assertConversationVisible } from '@/lib/server/domains/conversation/conversation-visibility'
import { parseTypeId } from '@/lib/server/domains/api/validation'
import { serviceActorFromApiAuth } from '@/lib/server/domains/api/service-actor'
import type { ApiAuthContext } from '@/lib/server/domains/api/auth'
import { validatedQuery } from '@/lib/server/domains/api/query'
import {
  macroList,
  macroTarget,
  type createMacroSchema,
  type macroPatch,
} from '@/lib/server/domains/api/macro-contract'

const macroId = (raw: string) => parseTypeId<MacroId>(raw, 'macro', 'macro ID')
export const list = (url: URL) => listMacros(validatedQuery(url, macroList).surface)
export const get = (id: string) => getMacro(macroId(id))
export const create = (auth: ApiAuthContext, input: z.infer<typeof createMacroSchema>) =>
  createMacro({ ...input, createdByPrincipalId: auth.principalId })
export const edit = (id: string, input: z.infer<typeof macroPatch>) =>
  updateMacro(macroId(id), input)
export async function remove(id: string) {
  await deleteMacro(macroId(id))
  return { id, deleted: true }
}

async function render(auth: ApiAuthContext, id: string, target: z.infer<typeof macroTarget>) {
  const conversationId = target.conversationId as ConversationId
  const actor = serviceActorFromApiAuth(auth)
  await assertConversationVisible(conversationId, actor)
  const macro = await get(id)
  assertMacroActionsAllowed(macro.actions, actor)
  const body = renderMacro(macro.body, await buildMacroContext(conversationId))
  return { conversationId, body, actions: macro.actions }
}
export function preview(auth: ApiAuthContext, id: string, url: URL) {
  return render(auth, id, validatedQuery(url, macroTarget))
}
export async function apply(auth: ApiAuthContext, id: string, input: z.infer<typeof macroTarget>) {
  const result = await render(auth, id, input)
  const applied = await applyMacroActions(
    result.conversationId,
    result.actions,
    serviceActorFromApiAuth(auth)
  )
  return { ...result, applied, sent: false }
}
