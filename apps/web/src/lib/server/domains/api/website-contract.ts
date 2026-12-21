import { z } from 'zod'
import { isValidTypeId } from '@quackback/ids'
import { reviewSummarySchema } from './review-contract'

export const sitePageLimit = 25
const hash = z.string().regex(/^[a-f0-9]{64}$/)
const adapter = z.enum(['website', 'docusaurus', 'mintlify'])
const root = z.string().max(1024)
const path = z.string().max(512)
export const websiteRequestSchema = z.strictObject({
  version: z.literal(1),
  updateDrafts: z.literal(true).optional(),
  workspaceId: z.string().refine((id) => isValidTypeId(id, 'workspace')),
  account: hash,
  mappingDigest: hash,
  root,
  adapter,
  categoryId: z.string().refine((id) => isValidTypeId(id, 'kb_category')),
  authorId: z.string().refine((id) => isValidTypeId(id, 'principal')),
})
const status = z.enum([
  'draft',
  'redirect',
  'navigation',
  'blocked',
  'unreachable',
  'unsupported',
  'asset',
  'invalid_link',
  'missing_title',
  'empty',
  'too_large',
  'outside_scope',
  'login',
  'version_or_language',
  'duplicate',
  'unread',
])
export const websiteDiscoverySchema = z.strictObject({
  root,
  adapter,
  complete: z.boolean(),
  reason: z
    .enum([
      'robots',
      'sitemap',
      'invalid_url',
      'page_limit',
      'byte_limit',
      'deadline',
      'incomplete_pages',
      'no_articles',
      'unresolved_links',
    ])
    .nullable(),
  sitemap: z.enum(['unread', 'missing', 'read', 'unsupported']),
  urlsInSitemap: z.number().int().nonnegative(),
  urlsInNavigation: z.number().int().nonnegative(),
  outsideScope: z.number().int().nonnegative(),
  duplicates: z.number().int().nonnegative(),
  pages: z
    .array(
      z.strictObject({ path, status, redirectTo: path.optional(), sourceKey: hash.optional() })
    )
    .max(sitePageLimit),
  contentDigest: hash.optional(),
})
export const websiteResponseSchema = z.strictObject({
  discovery: websiteDiscoverySchema,
  review: reviewSummarySchema.nullable(),
})
export type WebsiteRequest = z.infer<typeof websiteRequestSchema>
export type Discovery = z.infer<typeof websiteDiscoverySchema>
export type SitePage = Discovery['pages'][number]
