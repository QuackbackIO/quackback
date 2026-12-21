import { z } from 'zod'
import { boardIdSchema, postStatusIdSchema, tagIdsSchema } from '@quackback/ids/zod'
import type { TiptapContent as DbTiptapContent } from '@/lib/shared/db-types'
import { PageLimitSchema } from './taxonomy'
import { PUBLIC_FEED_VIEWS, PUBLIC_POST_SORTS } from '@/lib/shared/types/filters'

/**
 * TipTap mark schema - validates mark types and their attributes
 */
const tiptapAttrValue = z.union([z.string(), z.number(), z.boolean(), z.null()])

const tiptapMarkSchema = z.object({
  type: z.enum(['bold', 'italic', 'underline', 'strike', 'code', 'link']),
  attrs: z.record(z.string(), tiptapAttrValue).optional(),
})

/**
 * TipTap node schema - validates node types and basic structure.
 * Uses z.lazy for recursive content validation.
 *
 * Uses z.ZodType<TiptapContent> (from DB types) so the inferred schema types
 * are compatible with DB column types. Runtime validation still enforces node
 * type allowlists and structure. Deep attribute sanitization is handled by
 * sanitizeTiptapContent() at the server function layer.
 */
const tiptapNodeSchema: z.ZodType<DbTiptapContent> = z.lazy(() =>
  z.object({
    type: z.enum([
      'doc',
      'paragraph',
      'heading',
      'text',
      'bulletList',
      'orderedList',
      'listItem',
      'taskList',
      'taskItem',
      'blockquote',
      'codeBlock',
      'image',
      'resizableImage',
      'youtube',
      'video',
      'horizontalRule',
      'hardBreak',
      'table',
      'tableRow',
      'tableHeader',
      'tableCell',
      'emoji',
      'mention',
    ]),
    content: z.array(tiptapNodeSchema).optional(),
    text: z.string().optional(),
    marks: z.array(tiptapMarkSchema).optional(),
    attrs: z
      .preprocess(
        (val) => {
          // TipTap extensions (e.g. resizableImage) may include undefined attr values
          // like caption: undefined. Strip them before validation.
          if (val && typeof val === 'object' && !Array.isArray(val)) {
            return Object.fromEntries(
              Object.entries(val as Record<string, unknown>).filter(([, v]) => v !== undefined)
            )
          }
          return val
        },
        z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()]))
      )
      .optional(),
  })
)

/**
 * The deepest nesting a document may arrive with. The editor produces a
 * fraction of this, and the sanitizer keeps less; the bound exists so the
 * recursive node schema below never descends far enough to exhaust the stack.
 */
export const TIPTAP_MAX_DEPTH = 100

/** True when no chain of `content` arrays in `value` is deeper than `maxDepth`. */
function isWithinContentDepth(value: unknown, maxDepth: number): boolean {
  let level: unknown[] = [value]
  for (let depth = 0; level.length > 0; depth++) {
    if (depth > maxDepth) return false
    const next: unknown[] = []
    for (const node of level) {
      const children = (node as { content?: unknown } | null)?.content
      if (Array.isArray(children)) for (const child of children) next.push(child)
    }
    level = next
  }
  return true
}

/**
 * TipTap JSON content schema - validates the top-level document structure
 * and recursively validates all child nodes. The depth check runs first, and
 * a document that fails it is refused without the recursive pass.
 */
export const tiptapContentSchema: z.ZodType<DbTiptapContent> = z
  .unknown()
  .refine((value) => isWithinContentDepth(value, TIPTAP_MAX_DEPTH), {
    message: 'Content is nested too deeply',
  })
  .pipe(
    z.object({
      type: z.literal('doc'),
      content: z.array(tiptapNodeSchema).optional(),
    })
  )

/**
 * Schema for admin creating a post
 */
export const createPostSchema = z.object({
  title: z.string().min(1, 'Title is required').max(200),
  content: z.string().max(10000),
  contentJson: tiptapContentSchema.optional(),
  boardId: boardIdSchema,
  statusId: postStatusIdSchema.optional(),
  tagIds: tagIdsSchema,
})

/**
 * Schema for admin editing a post
 */
export const editPostSchema = z.object({
  title: z.string().min(1, 'Title is required').max(200),
  content: z.string().max(10000),
  boardId: boardIdSchema,
  statusId: postStatusIdSchema.optional(),
  tagIds: tagIdsSchema,
})

// Inferred types from schemas (for form values - uses plain strings due to resolver inference)
export type CreatePostFormData = z.infer<typeof createPostSchema>
export type EditPostFormData = z.infer<typeof editPostSchema>
export type { DbTiptapContent as TiptapContent }

export const listPublicPostsSchema = z.object({
  boardSlug: z.string().optional(),
  search: z.string().optional(),
  statusIds: z.array(z.string()).optional(),
  statusSlugs: z.array(z.string()).optional(),
  tagIds: z.array(z.string()).optional(),
  sort: z.enum(PUBLIC_POST_SORTS).optional().default('top'),
  page: z.number().int().min(1).optional().default(1),
  limit: z.number().int().min(1).max(100).optional().default(20),
  minVotes: z.number().int().min(1).optional(),
  dateFrom: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .refine((s) => !Number.isNaN(new Date(s).getTime()), 'Invalid calendar date')
    .optional(),
  responded: z.enum(['responded', 'unresponded']).optional(),
  owner: z.string().optional(),
  segmentIds: z.array(z.string()).optional(),
  view: z.enum(PUBLIC_FEED_VIEWS).optional(),
  /** False skips the panel counts, when the caller already holds them. */
  facets: z.boolean().optional(),
})
export type ListPublicPostsInput = z.infer<typeof listPublicPostsSchema>

/**
 * Session context a host page attaches to feedback through the widget
 * (`Quackback.metadata`). Stored on the post, so it is bounded: entries over
 * the limits are dropped and the post is still taken, since a host page that
 * sends too much should not lose its visitor's feedback.
 */
export const POST_METADATA_MAX_KEYS = 50
export const POST_METADATA_MAX_KEY_LENGTH = 100
export const POST_METADATA_MAX_VALUE_LENGTH = 1000

/** The first POST_METADATA_MAX_KEYS entries whose key and value are within bounds. */
export function boundPostMetadata(metadata: Record<string, string>): Record<string, string> {
  const kept: Record<string, string> = {}
  let count = 0
  for (const [key, value] of Object.entries(metadata)) {
    if (count >= POST_METADATA_MAX_KEYS) break
    if (key.length === 0 || key.length > POST_METADATA_MAX_KEY_LENGTH) continue
    if (value.length > POST_METADATA_MAX_VALUE_LENGTH) continue
    kept[key] = value
    count++
  }
  return kept
}

const postMetadataSchema = z.record(z.string(), z.string()).transform(boundPostMetadata)

export const createPublicPostSchema = z.object({
  boardId: z.string(),
  title: z.string().min(1, 'Title is required').max(200),
  content: z.string().max(10000).optional().default(''),
  contentJson: tiptapContentSchema.optional(),
  metadata: postMetadataSchema.optional(),
  /** One logical draft, including retries after a lost response. */
  attemptId: z.uuid().optional(),
  customFields: z.record(z.string(), z.unknown()).optional(),
  /** Files to attach, by id. The service enforces the cap and who may attach. */
  attachments: z
    .array(z.object({ fileId: z.string() }))
    .max(50)
    .optional(),
})
export type CreatePublicPostInput = z.infer<typeof createPublicPostSchema>

export const toggleVoteSchema = z.object({
  postId: z.string(),
  // The widget sends the choice the visitor made. Existing clients still toggle.
  desiredVoted: z.boolean().optional(),
})
export type ToggleVoteInput = z.infer<typeof toggleVoteSchema>

export const fetchPublicPostDetailSchema = z.object({
  postId: z.string(),
  commentsCursor: z.string().nullish(),
  commentsLimit: PageLimitSchema,
})
export type FetchPublicPostDetailInput = z.infer<typeof fetchPublicPostDetailSchema>
