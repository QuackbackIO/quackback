/**
 * Snippet CRUD server fns for the assistant knowledge settings. Listing opens
 * to either AI permission; changing a snippet takes the AI permission of
 * every assistant it is on now and every assistant it is put on
 * (`assertCanChangeAiItem`), so only a customer AI manager can put a snippet
 * in front of customers. Wiring assistant.snippet.* events into the AI-config
 * audit changelog is deferred.
 */
import { z } from 'zod'
import { createServerFn } from '@tanstack/react-start'
import type { AssistantSnippetId } from '@quackback/ids'
import { logger } from '@/lib/server/logger'
import { requireAuth, assertAnyPermission } from './auth-helpers'
import { AI_ANY_PERMISSIONS } from '@/lib/shared/ai-permissions'
import { assistantAvailabilitySchema } from '@/lib/shared/assistant/availability'
import { assertCanChangeAiItem, requestedAvailability } from './ai-item-access'

const log = logger.child({ component: 'assistant-snippets' })

const createSnippetSchema = z.object({
  title: z.string().min(1).max(120),
  content: z.string().min(1).max(2000),
  /** Omitted: every assistant the creator manages. */
  availability: assistantAvailabilitySchema.optional(),
  enabled: z.boolean().optional(),
})

const updateSnippetSchema = z.object({
  id: z.string(),
  title: z.string().min(1).max(120).optional(),
  content: z.string().min(1).max(2000).optional(),
  availability: assistantAvailabilitySchema.optional(),
  enabled: z.boolean().optional(),
})

const deleteSnippetSchema = z.object({ id: z.string() })

/** All snippets, enabled or not, each with its availability — the admin list shows every snippet. */
export const listSnippetsFn = createServerFn({ method: 'GET' }).handler(async () => {
  log.debug('list snippets')
  assertAnyPermission(await requireAuth(), AI_ANY_PERMISSIONS)
  const { listSnippets } = await import('@/lib/server/domains/assistant/snippet.service')
  return listSnippets()
})

export const createSnippetFn = createServerFn({ method: 'POST' })
  .validator(createSnippetSchema)
  .handler(async ({ data }) => {
    log.info('create snippet')
    const ctx = await requireAuth()
    const availability = requestedAvailability(ctx, data.availability)
    assertCanChangeAiItem(ctx, null, availability)
    const { createSnippet } = await import('@/lib/server/domains/assistant/snippet.service')
    return createSnippet({
      title: data.title,
      content: data.content,
      availability,
      enabled: data.enabled,
      createdById: ctx.principal.id,
    })
  })

export const updateSnippetFn = createServerFn({ method: 'POST' })
  .validator(updateSnippetSchema)
  .handler(async ({ data }) => {
    log.info('update snippet')
    const ctx = await requireAuth()
    assertCanChangeAiItem(ctx, null, data.availability ?? null)
    const { updateSnippet } = await import('@/lib/server/domains/assistant/snippet.service')
    return updateSnippet(
      data.id as AssistantSnippetId,
      {
        title: data.title,
        content: data.content,
        availability: data.availability,
        enabled: data.enabled,
      },
      (current) => assertCanChangeAiItem(ctx, current, data.availability ?? null)
    )
  })

export const deleteSnippetFn = createServerFn({ method: 'POST' })
  .validator(deleteSnippetSchema)
  .handler(async ({ data }) => {
    log.info('delete snippet')
    const ctx = await requireAuth()
    assertCanChangeAiItem(ctx, null, null)
    const { deleteSnippet } = await import('@/lib/server/domains/assistant/snippet.service')
    await deleteSnippet(data.id as AssistantSnippetId, (current) =>
      assertCanChangeAiItem(ctx, current, null)
    )
    return { id: data.id }
  })
