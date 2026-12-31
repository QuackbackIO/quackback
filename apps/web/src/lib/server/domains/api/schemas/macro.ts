import { resource } from './resource'
import { macroList, createMacroSchema, macroPatch, macroTarget } from '../macro-contract'
import { z } from 'zod'
import { TypeIdSchema as id } from '../openapi'
import { macroScopeSchema, macroActionSchema } from '@/lib/shared/schemas/macros'
const macro = z.object({
  id,
  name: z.string(),
  scope: macroScopeSchema,
  body: z.string(),
  actions: z.array(macroActionSchema),
})
const rendered = z.object({
  conversationId: id,
  body: z.string(),
  actions: z.array(macroActionSchema),
})

resource('/macros', 'Macros', {
  get: { summary: 'List saved reply macros', query: macroList, data: z.array(macro) },
  post: {
    summary: 'Create a reusable reply and optional bundled actions',
    body: createMacroSchema,
    created: true,
    data: macro,
  },
})
resource('/macros/{macroId}', 'Macros', {
  get: { summary: 'Show the reply text and bundled actions', data: macro },
  patch: { summary: 'Change a saved reply or its actions', body: macroPatch, data: macro },
  delete: { summary: 'Remove a saved reply', data: z.object({ id, deleted: z.boolean() }) },
})
resource('/macros/{macroId}/preview', 'Macros', {
  get: {
    summary: 'Render a reply and inspect its actions without running them',
    query: macroTarget,
    data: rendered,
  },
})
resource('/macros/{macroId}/apply', 'Macros', {
  post: {
    summary: 'Run the actions and return the reply text without sending it',
    description:
      'The caller must be allowed to run every bundled action. The reply text is for review. Use conversations reply to send it.',
    body: macroTarget,
    data: rendered.extend({ sent: z.literal(false), applied: z.array(z.string()) }),
  },
})
