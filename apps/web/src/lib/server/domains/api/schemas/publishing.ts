import { resource } from './resource'
import {
  performanceLimit,
  searchTermQuery,
  publishingLimit,
  translationStatus,
  changelogLabelCreate,
  changelogLabelPatch,
  labelOrder,
  audienceQuery,
  shippedQuery,
} from '../publishing-contract'
import { z } from 'zod'
import { TypeIdSchema as id } from '../openapi'
const s = z.string(),
  n = z.number()
const text = z.object({ title: s, description: s.nullable(), content: s })
const translation = z.object({
  locale: s,
  title: s,
  status: z.enum(['draft', 'published']),
  updatedAt: s,
  needsUpdate: z.boolean(),
})
const label = z.object({
  id,
  name: s,
  color: s,
  segmentIds: z.array(id),
  position: n,
  createdAt: s,
})

resource('/help-center/articles/{articleId}/restore', 'Help Center', {
  post: {
    summary: 'Restore a deleted article within the recovery window',
    data: z.object({ id, restored: z.boolean(), publishedAt: s.nullable() }),
  },
})
resource('/help-center/categories/{categoryId}/restore', 'Help Center', {
  post: {
    summary: 'Restore a deleted category within the recovery window',
    data: z.object({ id, restored: z.boolean(), isPublic: z.boolean() }),
  },
})
resource('/help-center/articles/performance', 'Help Center', {
  get: {
    summary: 'Rank articles by views and helpfulness',
    query: performanceLimit,
    data: z.array(
      z.object({
        id,
        title: s,
        slug: s,
        status: s,
        categoryName: s,
        viewCount: n,
        helpfulCount: n,
        notHelpfulCount: n,
      })
    ),
  },
})
resource('/help-center/articles/search-terms', 'Help Center', {
  get: {
    summary: 'Rank search terms and zero-result searches',
    query: searchTermQuery,
    data: z.array(
      z.object({
        term: s,
        normalizedQuery: s,
        searches: n,
        zeroResultSearches: n,
        lastSearchedAt: s,
      })
    ),
  },
})
resource('/help-center/articles/{articleId}/feedback-reasons', 'Help Center', {
  get: {
    summary: 'Read reasons given with article feedback',
    query: publishingLimit,
    data: z.array(z.object({ id, reason: s, createdAt: s })),
  },
})
resource('/help-center/articles/{articleId}/translations', 'Help Center', {
  get: {
    summary: 'List translations and pending updates for an article',
    data: z.array(translation.extend({ updateReady: z.boolean() })),
  },
})
resource('/help-center/categories/{categoryId}/translations', 'Help Center', {
  get: {
    summary: 'List translated category names and descriptions',
    data: z.array(z.object({ locale: s, name: s, description: s.nullable(), updatedAt: s })),
  },
})
resource('/help-center/articles/{articleId}/translations/{locale}/changes', 'Help Center', {
  get: {
    summary: 'Compare live and proposed translations against source changes',
    data: z.object({
      source: z.object({ before: text.nullable(), after: text }),
      update: z.object({ live: text, pending: text }).nullable(),
    }),
  },
})
resource('/help-center/articles/{articleId}/translations/{locale}/status', 'Help Center', {
  post: {
    summary: 'Publish or unpublish a saved article translation',
    body: translationStatus,
    data: translation.extend({ updateReady: z.boolean() }),
  },
})
resource('/changelog/{entryId}/translations/{locale}/status', 'Changelog', {
  post: {
    summary: 'Publish or unpublish a saved changelog translation',
    body: translationStatus,
    data: translation.extend({ content: s }),
  },
})
resource('/changelog/labels', 'Changelog', {
  get: { summary: 'List changelog labels and segment restrictions', data: z.array(label) },
  post: {
    summary: 'Create a changelog label',
    body: changelogLabelCreate,
    created: true,
    data: label,
  },
})
resource('/changelog/labels/{releaseLabelId}', 'Changelog', {
  patch: {
    summary: 'Edit a changelog label or its audience',
    body: changelogLabelPatch,
    data: label,
  },
  delete: {
    summary: 'Delete a label and remove its audience gate',
    data: z.object({ id, deleted: z.boolean() }),
  },
})
resource('/changelog/labels/order', 'Changelog', {
  put: {
    summary: 'Reorder changelog labels',
    body: labelOrder,
    data: z.object({ ids: z.array(id) }),
  },
})
resource('/changelog/{entryId}/audience', 'Changelog', {
  get: {
    summary: 'Preview eligible subscriber counts by language',
    query: audienceQuery,
    data: z.object({
      total: n,
      ownLocale: s,
      languages: z.array(z.object({ locale: s, count: n, hasVersion: z.boolean() })),
    }),
  },
})
resource('/changelog/top', 'Changelog', {
  get: {
    summary: 'Rank published changelog entries by views',
    query: publishingLimit,
    data: z.array(z.object({ id, title: s, viewCount: n, publishedAt: s })),
  },
})
resource('/changelog/shipped', 'Changelog', {
  get: {
    summary: 'Find completed feedback to link to a release',
    description:
      'Requires write:changelog + read:feedback and all corresponding workspace permissions.',
    query: shippedQuery,
    data: z.array(
      z.object({ id, title: s, voteCount: n, boardSlug: s, authorName: s.nullable(), createdAt: s })
    ),
  },
})
