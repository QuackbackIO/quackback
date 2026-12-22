/**
 * Zod Schemas for Changelog Operations
 *
 * Shared validation schemas used by both client and server.
 */

import { z } from 'zod'
import { PageLimitSchema } from './taxonomy'
import { tiptapContentSchema } from './posts'
import { MAX_MARKDOWN_LENGTH, MARKDOWN_TOO_LONG } from '../markdown-length'

/**
 * Publish state schema
 */
export const publishStateSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('draft') }),
  z.object({ type: z.literal('scheduled'), publishAt: z.coerce.date() }),
  z.object({ type: z.literal('published'), publishAt: z.coerce.date().optional() }),
])

/**
 * Create changelog input schema
 */
export const createChangelogSchema = z.object({
  attemptId: z.uuid().optional(),
  title: z.string().min(1).max(200),
  content: z.string().max(MAX_MARKDOWN_LENGTH, MARKDOWN_TOO_LONG),
  contentJson: tiptapContentSchema.nullable().optional(),
  linkedPostIds: z.array(z.string()).optional(),
  categoryIds: z.array(z.string()).optional(),
  publishState: publishStateSchema,
  displayDate: z.coerce.date().nullable().optional(),
  /** Hero image URL shown atop the public entry detail page; null clears it. */
  featuredImageUrl: z.string().max(2048).nullable().optional(),
  /**
   * Publish-notification targeting: a non-empty list restricts the
   * subscriber fan-out to members of those segments; omitted/[] broadcasts
   * to every subscriber.
   */
  segmentIds: z.array(z.string()).max(50).optional(),
  /** Whether the widget's "What's new" card above the launcher may announce
   *  this entry; default true. */
  announceOnLauncher: z.boolean().optional(),
  /** Notify subscribers by email and in-app on first publication. Defaults to true. */
  notify: z.boolean().optional(),
})

/**
 * Update changelog input schema
 */
export const updateChangelogSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1).max(200).optional(),
  content: z.string().max(MAX_MARKDOWN_LENGTH, MARKDOWN_TOO_LONG).optional(),
  contentJson: tiptapContentSchema.nullable().optional(),
  linkedPostIds: z.array(z.string()).optional(),
  categoryIds: z.array(z.string()).optional(),
  publishState: publishStateSchema.optional(),
  displayDate: z.coerce.date().nullable().optional(),
  /** Hero image URL shown atop the public entry detail page; null clears it. */
  featuredImageUrl: z.string().max(2048).nullable().optional(),
  /**
   * Publish-notification targeting: a non-empty list restricts the
   * subscriber fan-out to members of those segments; omitted/[] broadcasts
   * to every subscriber.
   */
  segmentIds: z.array(z.string()).max(50).optional(),
  /** Whether the widget's "What's new" card above the launcher may announce
   *  this entry; default true. */
  announceOnLauncher: z.boolean().optional(),
  /** Omit to keep the saved publication choice. */
  notify: z.boolean().optional(),
  /** The choice the editor reviewed. Null means it was on hold. */
  expectedNotify: z.boolean().nullable().optional(),
})

/**
 * List changelogs params schema
 */
export const listChangelogsSchema = z.object({
  filterText: z.string().optional(),
  status: z.enum(['draft', 'scheduled', 'published', 'all']).optional(),
  cursor: z.string().optional(),
  limit: PageLimitSchema,
  sort: z.enum(['newest', 'oldest']).optional(),
})

/**
 * Get changelog by ID schema
 */
export const getChangelogSchema = z.object({
  id: z.string().min(1),
})

/**
 * Delete changelog schema
 */
export const deleteChangelogSchema = z.object({
  id: z.string().min(1),
})

/**
 * Top-viewed changelogs params schema
 */
export const topViewedChangelogsSchema = z.object({
  limit: z.number().int().positive().max(20).optional(),
})

/**
 * List public changelogs params schema
 */
export const listPublicChangelogsSchema = z.object({
  cursor: z.string().optional(),
  limit: PageLimitSchema,
})

/** The widget's reads also send the language the widget shows. */
const widgetPageLocale = { locale: z.string().max(35).optional() }
export const widgetListChangelogsSchema = listPublicChangelogsSchema.extend(widgetPageLocale)
export const widgetGetChangelogSchema = getChangelogSchema.extend(widgetPageLocale)

// Export types inferred from schemas
export type CreateChangelogInput = z.infer<typeof createChangelogSchema>
export type UpdateChangelogInput = z.infer<typeof updateChangelogSchema>
export type ListChangelogsParams = z.infer<typeof listChangelogsSchema>
export type PublishState = z.infer<typeof publishStateSchema>

/**
 * Convert a server-side status + publishedAt into a PublishState discriminated union.
 * The publishedAt value is carried through for published entries so that later
 * updates don't silently reset the publish date to `now()` — the update path in
 * changelog.service.ts does `state.publishAt ?? new Date()` and would otherwise
 * clobber the original timestamp every time anything on the entry was edited.
 */
export function toPublishState(
  status: 'draft' | 'scheduled' | 'published',
  publishedAt: string | Date | null
): PublishState {
  switch (status) {
    case 'draft':
      return { type: 'draft' }
    case 'scheduled':
      return { type: 'scheduled', publishAt: publishedAt ? new Date(publishedAt) : new Date() }
    case 'published':
      return {
        type: 'published',
        publishAt: publishedAt ? new Date(publishedAt) : undefined,
      }
  }
}

/**
 * Derive a PublishState from an optional publishedAt ISO datetime string.
 *
 * - No value / undefined -> draft
 * - Future date -> scheduled (carries the target date)
 * - Past or current date -> published (carries the date so backdating works;
 *   without this, the service layer falls back to `new Date()` and the entry
 *   gets stamped with the current moment instead of the requested past date)
 */
export function publishedAtToPublishState(publishedAt?: string): PublishState {
  if (!publishedAt) {
    return { type: 'draft' }
  }
  const publishDate = new Date(publishedAt)
  if (publishDate > new Date()) {
    return { type: 'scheduled', publishAt: publishDate }
  }
  return { type: 'published', publishAt: publishDate }
}
