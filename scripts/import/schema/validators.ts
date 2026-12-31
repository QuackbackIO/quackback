/**
 * Zod validation schemas for intermediate format
 *
 * These validate CSV data after parsing to ensure it matches
 * the expected intermediate format before import.
 */

import { z } from 'zod'

// Accept valid email, empty string (convert to undefined), or undefined
const optionalEmail = z
  .string()
  .transform((val) => (val === '' ? undefined : val))
  .pipe(z.string().email().optional())
  .optional()

// Empty cells and absent columns are equivalent. Reject calendar rollover
// and timestamps without a zone so the host timezone cannot change replay.
const timestamp = z
  .union([z.iso.date(), z.iso.datetime({ offset: true }), z.literal('')])
  .optional()

const booleanFromString = z
  .union([z.boolean(), z.string().regex(/^(true|false|1|0)?$/i)])
  .optional()
  .transform((val): boolean => {
    if (val === undefined) return false
    if (typeof val === 'boolean') return val
    return val.toLowerCase() === 'true' || val === '1'
  })

export const intermediatePostSchema = z.strictObject({
  id: z.string().min(1, 'Post ID is required'),
  title: z.string().min(1, 'Title is required').max(200),
  body: z.string().min(1, 'Body is required').max(10000),
  authorEmail: optionalEmail,
  authorName: z.string().optional(),
  board: z.string().optional(),
  status: z.string().optional(),
  moderation: z
    .enum(['published', 'pending', 'spam', 'archived', ''])
    .optional()
    .transform((val): 'published' | 'pending' | 'spam' | 'archived' => val || 'published'),
  tags: z.string().optional(),
  roadmap: z.string().optional(),
  voteCount: z.coerce.number().int().min(0).optional(),
  createdAt: timestamp,
  response: z.string().optional(),
  responseAt: timestamp,
  responseBy: optionalEmail,
})

export const intermediateCommentSchema = z.strictObject({
  id: z.string().optional(),
  parentId: z.string().optional(),
  postId: z.string().min(1, 'Post ID is required'),
  authorEmail: optionalEmail,
  authorName: z.string().optional(),
  body: z.string().min(1, 'Comment body is required').max(5000),
  isStaff: booleanFromString,
  isPrivate: booleanFromString,
  createdAt: timestamp,
})

export const intermediateVoteSchema = z.strictObject({
  postId: z.string().min(1, 'Post ID is required'),
  voterEmail: z.string().email('Valid voter email is required'),
  createdAt: timestamp,
})

export const intermediateNoteSchema = z.strictObject({
  postId: z.string().min(1, 'Post ID is required'),
  authorEmail: optionalEmail,
  authorName: z.string().optional(),
  body: z.string().min(1, 'Note body is required').max(5000),
  createdAt: timestamp,
})
