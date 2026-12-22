import type { ApiAuthContext } from '../../api/auth'
import { kvSetNx } from '@/lib/server/kv/pg-kv'
import { RateLimitError, ValidationError } from '@/lib/shared/errors'
import { digest, MAX_PLAN_BYTES, planInputSchema } from '../../api/review-contract'
import type { WebsiteRequest } from '../../api/website-contract'
import { checkWebsiteDestination, sourceRecordKey, stageImport } from '../review-service'
import { readWebsite, invalidWebsite } from './reader'
import { siteRoot } from './scope'

export async function stageWebsite(auth: ApiAuthContext, request: WebsiteRequest) {
  const { workspaceId, account, categoryId, authorId, mappingDigest } = request
  // Authenticate, check the feature, category and author, and reserve the
  // workspace budget before opening the worker or making any public request.
  const locale = await checkWebsiteDestination(auth, request)
  const root = siteRoot(request.root)
  if (!root) throw invalidWebsite()
  if (!(await kvSetNx('reviewed-site:' + workspaceId, true, 60))) throw new RateLimitError(60)
  const { discovery, articles } = await readWebsite(request, locale)
  if (!discovery.complete) return { discovery, review: null }
  const id = (path: string) => digest(root.origin + path)
  const records = articles.map((article) => ({
    id: id(article.path),
    title: article.title,
    content: article.content,
    locale,
    links: article.links.map((link) => ({ url: link.url, target: id(link.target) })),
  }))
  for (const page of discovery.pages)
    if (page.status === 'draft') {
      page.sourceKey = sourceRecordKey(workspaceId, account, 'article', id(page.path))
    }
  // Bind the public path inventory to the staged articles. A saved inventory
  // can then be checked against the receipt without retaining source URLs.
  discovery.contentDigest = digest(records)
  const input = {
    version: 1,
    workspaceId,
    account,
    mappingDigest,
    kind: 'article',
    ...(request.updateDrafts ? { updateDrafts: true } : {}),
    categoryId,
    authorId,
    records,
    excluded: { columns: 0, tables: 0, relatedRecords: 0, authorEmails: 0, voteTotals: 0 },
    sourceDigest: digest(discovery),
  }
  if (Buffer.byteLength(JSON.stringify(input)) > MAX_PLAN_BYTES)
    throw new ValidationError('IMPORT_TOO_LARGE', 'Choose a smaller documentation path.')
  const checked = planInputSchema.safeParse(input)
  if (!checked.success)
    throw new ValidationError('INVALID_IMPORT', 'These articles require a local export.')
  // Only normalized drafts go into encrypted staging. No response bodies,
  // source site configuration, redirects or cookies survive in a receipt.
  return { discovery, review: await stageImport(auth, checked.data) }
}
