/**
 * Input/Output types for Changelog Service operations
 */

import type { TiptapContent } from '@/lib/server/db'
import type {
  ChangelogId,
  ChangelogCategoryId,
  PrincipalId,
  PostId,
  SegmentId,
} from '@quackback/ids'
import type { PublishState } from '@/lib/shared/schemas/changelog'

export type { PublishState } from '@/lib/shared/schemas/changelog'

/** Category summary attached to an entry (admin + public projections). */
export interface ChangelogCategorySummary {
  id: ChangelogCategoryId
  name: string
  color: string
}

// ============================================================================
// Input Types
// ============================================================================

/**
 * Input for creating a new changelog entry
 */
export interface CreateChangelogInput {
  attemptId?: string
  title: string
  content: string
  contentJson?: TiptapContent | null
  /** IDs of posts to link to this changelog entry */
  linkedPostIds?: PostId[]
  /** IDs of categories (labels) to attach to this changelog entry */
  categoryIds?: ChangelogCategoryId[]
  /** Publish state */
  publishState: PublishState
  displayDate?: Date | null
  /** Hero image URL rendered at the top of the public entry detail page */
  featuredImageUrl?: string | null
  /**
   * Publish-notification targeting: a non-empty list restricts the
   * subscriber fan-out to members of those segments; omitted/[] broadcasts
   * to every subscriber.
   */
  segmentIds?: SegmentId[]
  /**
   * Whether the widget's "What's new" card above the launcher may announce
   * this entry, when the workspace turns that card on. Defaults to true; off
   * still counts the entry as unread and lists it in the widget's changelog.
   */
  announceOnLauncher?: boolean
  /**
   * Whether publishing this entry should dispatch the subscriber
   * notification. Defaults to true; false stamps `notifiedAt` without
   * sending (the atomic-claim idempotence still applies — see
   * notifyChangelogPublished).
   */
  notify?: boolean
}

/**
 * Input for updating an existing changelog entry
 */
export interface UpdateChangelogInput {
  title?: string
  content?: string
  contentJson?: TiptapContent | null
  /** IDs of posts to link (replaces existing links) */
  linkedPostIds?: PostId[]
  /** IDs of categories to attach (replaces existing links) */
  categoryIds?: ChangelogCategoryId[]
  /** Publish state (if changing) */
  publishState?: PublishState
  displayDate?: Date | null
  /** Hero image URL (null clears it) */
  featuredImageUrl?: string | null
  /** See {@link CreateChangelogInput.segmentIds}. Replaces the existing list. */
  segmentIds?: SegmentId[]
  /** See {@link CreateChangelogInput.announceOnLauncher}. */
  announceOnLauncher?: boolean
  /** Omit to keep the saved choice, including when rescheduling. */
  notify?: boolean
  /** Compare with the unclaimed entry at save time. Null means on hold. */
  expectedNotify?: boolean | null
}

/**
 * Parameters for listing changelog entries
 */
export interface ListChangelogParams {
  /** Full-text search for the MCP search tool. */
  search?: string
  /** Literal substring of title, body or author in the admin list. */
  filterText?: string
  /** Filter by status */
  status?: 'draft' | 'scheduled' | 'published' | 'all'
  /** Cursor-based pagination */
  cursor?: string
  /** Number of items to return */
  limit?: number
  /** Order by creation time; defaults to newest first */
  sort?: 'newest' | 'oldest'
}

// ============================================================================
// Output Types
// ============================================================================

/**
 * Changelog entry with author and linked posts (admin view)
 */
export interface ChangelogEntryWithDetails {
  id: ChangelogId
  title: string
  content: string
  contentJson: TiptapContent | null
  principalId: PrincipalId | null
  publishedAt: Date | null
  displayDate: Date | null
  /** Hero image URL rendered at the top of the public entry detail page */
  featuredImageUrl: string | null
  /** Publish-notification segment targeting ([] = broadcast to everyone). */
  segmentIds: SegmentId[]
  /** See {@link CreateChangelogInput.announceOnLauncher}. */
  announceOnLauncher: boolean
  /** Null when an older publication has no recorded choice. */
  notifyOnPublish: boolean | null
  /** Includes a completed quiet publication, not proof of delivery. */
  notificationClaimed: boolean
  createdAt: Date
  updatedAt: Date
  /** Author information - only shown in admin views */
  author: ChangelogAuthor | null
  /** Linked posts */
  linkedPosts: ChangelogLinkedPost[]
  /** Attached categories (labels) */
  categories: ChangelogCategorySummary[]
  /** Computed status based on publishedAt */
  status: 'draft' | 'scheduled' | 'published'
  /** In-app view count. Email open/click tracking is out of scope. */
  viewCount: number
  /** The language the entry's own title and body are written in. */
  locale: string
}

/**
 * A published entry's rank in the admin "Top viewed" table.
 */
export interface TopViewedChangelogEntry {
  id: ChangelogId
  title: string
  viewCount: number
  publishedAt: Date
}

/**
 * Changelog author information
 */
export interface ChangelogAuthor {
  id: PrincipalId
  name: string
  avatarUrl: string | null
}

/**
 * Linked post summary for changelog
 */
export interface ChangelogLinkedPost {
  id: PostId
  title: string
  voteCount: number
  status: {
    name: string
    color: string
  } | null
}

/**
 * Paginated changelog list result
 */
export interface ChangelogListResult {
  items: ChangelogEntryWithDetails[]
  nextCursor: string | null
  hasMore: boolean
}

/**
 * Public changelog entry for portal view (no author info)
 */
export interface PublicChangelogEntry {
  id: ChangelogId
  title: string
  content: string
  contentJson: TiptapContent | null
  publishedAt: Date
  /** A stored display override names a calendar day in UTC. */
  dateOnly?: boolean
  /** Hero image URL rendered at the top of the public entry detail page */
  featuredImageUrl: string | null
  linkedPosts: PublicChangelogLinkedPost[]
  categories: ChangelogCategorySummary[]
  /** The language the title and body are written in. */
  locale: string
  /**
   * True when the reader's language is one the changelog offers but the
   * entry has no published version in it, so its own text shows.
   */
  fellBack: boolean
}

/**
 * Public linked post for changelog portal
 */
export interface PublicChangelogLinkedPost {
  id: PostId
  title: string
  voteCount: number
  boardSlug: string
  status: {
    name: string
    color: string
  } | null
}

/**
 * Public changelog list result
 */
/** A listed public entry, with its announce choice for the widget's card.
 *  The portal leaves the choice out of what it sends. */
export interface PublicChangelogListEntry extends PublicChangelogEntry {
  /** Whether the widget's "What's new" card above the launcher may announce
   *  this entry. */
  announceOnLauncher: boolean
}

export interface PublicChangelogListResult {
  items: PublicChangelogListEntry[]
  nextCursor: string | null
  hasMore: boolean
}
