/**
 * Server functions for a held status notice (a roadmap drag's or portal team
 * action's toast): "Don't notify" and Add comment's pause. Kept out of
 * functions/posts.ts so pages that never show the toast load none of it.
 */
import { z } from 'zod'
import { createServerFn } from '@tanstack/react-start'
import type { PostId } from '@quackback/ids'
import { postIdSchema } from '@quackback/ids/zod'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { requireAuth } from './auth-helpers'
import {
  cancelHeldStatusNotice,
  pauseHeldStatusNotice,
} from '@/lib/server/domains/posts/post.status-hold'
import { logger } from '@/lib/server/logger'

const log = logger.child({ component: 'post-status-hold-fns' })

const heldNoticeSchema = z.object({
  id: postIdSchema,
  token: z.string().min(1).max(100),
})

/**
 * "Don't notify": cancel the followers' notice a status change is holding.
 * Returns whether it was still waiting (false once it has gone out).
 */
export const cancelHeldStatusNoticeFn = createServerFn({ method: 'POST' })
  .validator(heldNoticeSchema)
  .handler(async ({ data }) => {
    await requireAuth({ permission: PERMISSIONS.POST_SET_STATUS })
    const cancelled = await cancelHeldStatusNotice(data.id as PostId, data.token)
    log.info({ post_id: data.id, cancelled }, 'held status notice cancelled')
    return { cancelled }
  })

/**
 * Add comment on a held status change: stop the hold's clock while the
 * teammate writes (`paused`), or let it go out now (the dialog closed without
 * a comment). Returns whether the notice was still waiting.
 */
export const pauseHeldStatusNoticeFn = createServerFn({ method: 'POST' })
  .validator(heldNoticeSchema.extend({ paused: z.boolean() }))
  .handler(async ({ data }) => {
    await requireAuth({ permission: PERMISSIONS.POST_SET_STATUS })
    const waiting = await pauseHeldStatusNotice(data.id as PostId, data.token, data.paused)
    return { waiting }
  })
