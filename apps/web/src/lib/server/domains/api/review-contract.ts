import { z } from 'zod'
import { createHash } from 'node:crypto'
import { isValidTypeId } from '@quackback/ids'
import { ValidationError } from '@/lib/shared/errors'
import { readBoundedJson } from './bounded-json'

export const PLAN_LIFETIME_SECONDS = 24 * 60 * 60
export const MAX_PLAN_BYTES = 4 * 1024 * 1024
export const MAX_REVIEW_ROWS = 500
export const digest = (value: unknown) =>
  createHash('sha256').update(JSON.stringify(value)).digest('hex')
const hash = z.string().regex(/^[0-9a-f]{64}$/)
const safe = (limit: number) =>
  z
    .string()
    .max(limit)
    .refine((s) => !s.includes('\0'))
const title = safe(200).refine((value) => value.trim().length > 0)
const planId = z.string().refine((id) => isValidTypeId(id, 'import_run'))
const exclusions = z.strictObject({
  columns: z.number().int().nonnegative(),
  tables: z.number().int().nonnegative(),
  relatedRecords: z.number().int().nonnegative(),
  authorEmails: z.number().int().nonnegative(),
  voteTotals: z.number().int().nonnegative(),
})
const common = {
  version: z.literal(1),
  workspaceId: z.string().refine((id) => isValidTypeId(id, 'workspace')),
  // One account can migrate in multiple batches. Only hashes of the account
  // namespace and source IDs are needed to recover their durable mappings.
  account: hash,
  sourceDigest: hash,
  mappingDigest: hash,
  excluded: exclusions,
}
const post = z.strictObject({
  id: hash,
  title,
  content: safe(10000),
  authorName: safe(200).refine((name) => name.trim().length > 0 && !name.includes('@')),
  authorKey: hash,
  status: safe(160).optional(),
  tags: z.array(safe(50)).max(20),
  voteCount: z.number().int().min(0).max(2147483647),
  createdAt: z.iso.datetime({ offset: true }).optional(),
})
const article = z.strictObject({
  id: hash,
  title,
  content: safe(200000).refine((s) => s.trim().length > 0),
  locale: safe(35).optional(),
  links: z.array(z.strictObject({ url: safe(2048), target: hash })).max(2000),
})

export const planInputSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    ...common,
    kind: z.literal('post'),
    boardId: z.string().refine((id) => isValidTypeId(id, 'board')),
    visibility: z.enum(['private', 'public']),
    records: z.array(post).min(1).max(MAX_REVIEW_ROWS),
  }),
  z.strictObject({
    ...common,
    kind: z.literal('article'),
    updateDrafts: z.literal(true).optional().meta({
      description:
        'Allow a reviewed replacement only for unchanged, unpublished drafts from this same source.',
    }),
    categoryId: z.string().refine((id) => isValidTypeId(id, 'kb_category')),
    authorId: z.string().refine((id) => isValidTypeId(id, 'principal')),
    records: z.array(article).min(1).max(MAX_REVIEW_ROWS),
  }),
])

export const draftDiffQuery = z.strictObject({ record: z.string().regex(/^[1-9][0-9]{0,2}$/) })
export const applyInputSchema = z.strictObject({ planId, snapshot: hash })
export const reviewSummarySchema = z.strictObject({
  planId,
  snapshot: hash,
  kind: z.enum(['post', 'article']),
  expiresAt: z.iso.datetime(),
  workspaceId: common.workspaceId,
  sourceDigest: hash,
  mappingDigest: hash,
  destination: z.strictObject({
    id: z.string(),
    name: z.string(),
    visibility: z.enum(['private', 'public', 'draft']),
    revision: hash,
    authorId: z.string().optional(),
    locale: z.string().optional(),
  }),
  updates: z
    .array(
      z.strictObject({
        record: z.number().int().min(1).max(MAX_REVIEW_ROWS),
        articleId: z.string().refine((id) => isValidTypeId(id, 'article')),
        previous: hash,
        proposed: hash,
      })
    )
    .max(MAX_REVIEW_ROWS)
    .optional(),
  totals: z.strictObject({
    rows: z.number().int(),
    create: z.number().int(),
    update: z.number().int().nonnegative().optional(),
    unchanged: z.number().int(),
  }),
  excluded: exclusions,
  historicalVotes: z.number().int().nonnegative().optional(),
})
export type PlanInput = z.infer<typeof planInputSchema>
export type FeedbackInput = Extract<PlanInput, { kind: 'post' }>
export type DocsInput = Extract<PlanInput, { kind: 'article' }>
export type ReviewSummary = z.infer<typeof reviewSummarySchema>
export type ReviewTarget = ReviewSummary['destination']
export type ApplyInput = z.infer<typeof applyInputSchema>

export async function readPlanBody<T>(
  request: Request,
  schema: z.ZodType<T>,
  limit = MAX_PLAN_BYTES
): Promise<T> {
  try {
    return await readBoundedJson(request, schema, limit)
  } catch (error) {
    if (!(error instanceof ValidationError)) throw error
    throw new ValidationError(
      error.code === 'BODY_TOO_LARGE' ? 'IMPORT_TOO_LARGE' : 'INVALID_IMPORT',
      error.message
    )
  }
}
