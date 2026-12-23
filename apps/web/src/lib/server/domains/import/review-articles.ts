import {
  createId,
  toUuid,
  type KbArticleId,
  type KbCategoryId,
  type PrincipalId,
} from '@quackback/ids'
import {
  helpCenterArticles,
  helpCenterCategories,
  principal,
  eq,
  and,
  isNull,
  inArray,
  sql,
  type Transaction,
  type TiptapContent,
} from '@/lib/server/db'
import { projectContentJsonToMarkdown, hasImageNode } from '@/lib/server/markdown-tiptap'
import { ConflictError, ValidationError, NotFoundError } from '@/lib/shared/errors'
import { getExecuteRows } from '@/lib/server/utils/execute-rows'
import { hcArticlePath } from '@/lib/shared/help-center-url'
import { isTeamMember } from '@/lib/shared/roles'
import { slugify } from '@/lib/shared/utils/slugify'
import { digest, type DocsInput, type ReviewTarget } from '../api/review-contract'
import { BATCH_SIZE } from './import-row-resolver'
import { headingTargets, parseArticleMarkdown, resolveFragment } from './review-markdown'

export async function articleDigests(tx: Transaction, ids: string[], paths?: Map<string, string>) {
  const values = new Map<string, string>()
  if (!ids.length) return values
  const rows = await tx
    .select({
      id: helpCenterArticles.id,
      title: helpCenterArticles.title,
      content: helpCenterArticles.content,
      contentJson: helpCenterArticles.contentJson,
      category: helpCenterArticles.categoryId,
      author: helpCenterArticles.principalId,
      publishedAt: helpCenterArticles.publishedAt,
      slug: helpCenterArticles.slug,
      locale: helpCenterArticles.locale,
      segments: helpCenterArticles.segmentIds,
      position: helpCenterArticles.position,
      urlId: helpCenterArticles.urlId,
      description: helpCenterArticles.description,
      publicCategory: helpCenterCategories.isPublic,
      categorySegments: helpCenterCategories.segmentIds,
      parent: helpCenterCategories.parentId,
      authorType: principal.type,
      authorRole: principal.role,
      authorBlocked: principal.blockedAt,
    })
    .from(helpCenterArticles)
    .innerJoin(helpCenterCategories, eq(helpCenterCategories.id, helpCenterArticles.categoryId))
    .innerJoin(principal, eq(principal.id, helpCenterArticles.principalId))
    .where(
      and(
        inArray(helpCenterArticles.id, ids as KbArticleId[]),
        isNull(helpCenterArticles.deletedAt),
        isNull(helpCenterCategories.deletedAt)
      )
    )
    .for('share')
  for (const row of rows) {
    values.set(row.id, digest(row))
    paths?.set(row.id, hcArticlePath(row))
  }
  return values
}

// The API exposes only the one-based record number. Source paths and the
// mapping from a record to a local file stay with the caller.
function atArticle<T>(index: number, convert: () => T): T {
  try {
    return convert()
  } catch (error) {
    if (!(error instanceof ValidationError)) throw error
    throw new ValidationError(error.code, error.message, { record: index + 1 })
  }
}

// Preserve external links without dereferencing them. Never fetch or promote files on an import.
// Each relative URL must resolve to another selected article, and each
// mapped URL must survive conversion to a link in the canonical document.
function prepare(row: DocsInput['records'][number], ids: Set<string>) {
  const doc = parseArticleMarkdown(row.content)
  if (hasImageNode(doc))
    throw new ValidationError('IMPORT_ASSET', 'Article assets require a separate transfer.')
  const destinations = new Map(row.links.map((link) => [link.url, link.target]))
  const used = new Set<string>()
  const links: Array<{
    attrs: NonNullable<NonNullable<TiptapContent['marks']>[number]['attrs']>
    target: string
    fragment: string
  }> = []
  let local: Map<string, string> | undefined
  const stack = [doc]
  while (stack.length) {
    const node = stack.pop()!
    if (node.content) stack.push(...node.content)
    for (const mark of node.marks ?? []) {
      if (mark.type !== 'link') continue
      const url = mark.attrs?.href
      if (!mark.attrs || typeof url !== 'string')
        throw new ValidationError('IMPORT_LINK', 'A link has no destination.')
      if (/^(https?:\/\/|mailto:|tel:)/i.test(url)) continue
      if (url.startsWith('#')) {
        if (url.length > 1) mark.attrs.href = resolveFragment((local ??= headingTargets(doc)), url)
        continue
      }
      const target = destinations.get(url)
      if (!target || !ids.has(target))
        throw new ValidationError('IMPORT_LINK', 'An internal link has no matching article.')
      used.add(url)
      links.push({
        attrs: mark.attrs,
        target,
        fragment: url.includes('#') ? url.slice(url.indexOf('#')) : '',
      })
    }
  }
  if (used.size !== destinations.size)
    throw new ValidationError('IMPORT_LINK', 'Some mapped links did not survive conversion.')
  return { doc, links }
}

export async function articleDestination(
  tx: Transaction,
  input: Pick<DocsInput, 'categoryId' | 'authorId'>
) {
  const categoryId = input.categoryId as KbCategoryId
  const authorId = input.authorId as PrincipalId
  const [category] = await tx
    .select()
    .from(helpCenterCategories)
    .where(and(eq(helpCenterCategories.id, categoryId), isNull(helpCenterCategories.deletedAt)))
    .for('share')
  if (!category)
    throw new NotFoundError('IMPORT_CATEGORY_NOT_FOUND', 'Select an existing help category.')
  const [author] = await tx
    .select({
      id: principal.id,
      role: principal.role,
      type: principal.type,
      blocked: principal.blockedAt,
    })
    .from(principal)
    .where(eq(principal.id, authorId))
    .for('share')
  if (!author || author.blocked || author.type !== 'user' || !isTeamMember(author.role))
    throw new ValidationError(
      'IMPORT_AUTHOR',
      'Choose an active human teammate as the article author.'
    )
  return { author, category, authorId, categoryId }
}

export async function reviewArticles(
  tx: Transaction,
  input: DocsInput,
  locale: string,
  existing: Map<number, string>,
  updating: number[] = []
) {
  const { author, category, authorId, categoryId } = await articleDestination(tx, input)
  if (updating.length) {
    // articleDigests already holds a shared lock on every existing row.
    // Re-check the destination explicitly as the input digest also covers the
    // category and author. A new mapping must never reattribute or move pages.
    const allowed = await tx
      .select({ id: helpCenterArticles.id })
      .from(helpCenterArticles)
      .where(
        and(
          inArray(
            helpCenterArticles.id,
            updating.map((i) => existing.get(i) as KbArticleId)
          ),
          eq(helpCenterArticles.categoryId, categoryId),
          eq(helpCenterArticles.principalId, authorId),
          eq(helpCenterArticles.locale, locale),
          isNull(helpCenterArticles.deletedAt),
          isNull(helpCenterArticles.publishedAt)
        )
      )
    if (allowed.length !== updating.length)
      throw new ConflictError(
        'IMPORT_TARGET_CHANGED',
        'Update only unchanged drafts in their original category, language and authorship.'
      )
  }
  const ids = new Set(input.records.map((r) => r.id))
  const prepared = input.records.map((row, index) =>
    atArticle(index, () => {
      if (row.locale && row.locale !== locale)
        throw new ValidationError(
          'IMPORT_LOCALE',
          'Select documents in the main workspace language.'
        )
      const slug =
        (slugify(row.title).slice(0, 120) || 'article') +
        '-' +
        digest([input.account, row.id]).slice(0, 12)
      return { slug, ...prepare(row, ids) }
    })
  )
  const documents = new Map(input.records.map((r, i) => [r.id, prepared[i]!.doc]))
  const anchors = new Map<string, Map<string, string>>()
  prepared.forEach(({ links }, index) =>
    atArticle(index, () => {
      for (const link of links) {
        if (link.fragment.length < 2) continue
        let targets = anchors.get(link.target)
        if (!targets) {
          targets = headingTargets(documents.get(link.target)!)
          anchors.set(link.target, targets)
        }
        link.fragment = resolveFragment(targets, link.fragment)
      }
    })
  )
  const slugs = prepared.filter((_, i) => !existing.has(i)).map((p) => p.slug)
  if (slugs.length) {
    const conflict = await tx
      .select({ id: helpCenterArticles.id })
      .from(helpCenterArticles)
      .where(inArray(helpCenterArticles.slug, slugs))
      .limit(1)
    if (conflict.length)
      throw new ConflictError('IMPORT_SLUG', 'An article already uses a proposed slug.')
  }
  // Keep each new batch in the reviewed navigation order. Appending a
  // batch never renumbers or edits existing articles.
  const [last] = await tx
    .select({ position: sql<number>`coalesce(max(${helpCenterArticles.position}), -1)` })
    .from(helpCenterArticles)
    .where(and(eq(helpCenterArticles.categoryId, categoryId), isNull(helpCenterArticles.deletedAt)))
  const start = (last?.position ?? -1) + 1
  if (start + slugs.length > 2147483648)
    throw new ConflictError('IMPORT_ORDER', 'No article positions are available in this category.')
  const destination: ReviewTarget = {
    id: categoryId,
    name: category.name,
    authorId,
    locale,
    visibility: 'draft',
    revision: digest([
      category.id,
      category.updatedAt,
      category.parentId,
      category.isPublic,
      category.segmentIds,
      author,
      locale,
      start,
      prepared.map((p) => digest([p.slug, p.doc])),
    ]),
  }
  async function create(indexes: number[], _stagedAt: Date) {
    if (!indexes.length && !updating.length) return []
    const articleIds = indexes.map(() => createId('kb_article'))
    // First allocate the public numeric IDs inside this transaction. A cycle
    // of links can then be rewritten without publishing an unfinished page.
    if (indexes.length)
      await tx.insert(helpCenterArticles).values(
        indexes.map((i, n) => ({
          id: articleIds[n]!,
          categoryId,
          principalId: authorId,
          locale,
          title: input.records[i]!.title,
          slug: prepared[i]!.slug,
          position: start + n,
          content: '',
          publishedAt: null,
        }))
      )
    const all = new Map(existing)
    indexes.forEach((i, n) => all.set(i, articleIds[n]!))
    const targets = await tx
      .select({
        id: helpCenterArticles.id,
        urlId: helpCenterArticles.urlId,
        slug: helpCenterArticles.slug,
        locale: helpCenterArticles.locale,
      })
      .from(helpCenterArticles)
      .where(inArray(helpCenterArticles.id, [...all.values()] as KbArticleId[]))
    const urls = new Map<string, string>(targets.map((row) => [row.id, hcArticlePath(row)]))
    const bySource = new Map(input.records.map((row, i) => [row.id, urls.get(all.get(i)!)]))
    function linkedBody(i: number, id: KbArticleId) {
      const { doc, links } = prepared[i]!
      for (const link of links) {
        const url = bySource.get(link.target)
        if (!url)
          throw new ConflictError('IMPORT_LINK', 'The destination of an internal link moved.')
        link.attrs.href = url + link.fragment
      }
      const content = projectContentJsonToMarkdown(doc, input.records[i]!.content)
      if (
        content.length > 200000 ||
        links.some((link) => !content.includes(String(link.attrs.href)))
      )
        throw new ValidationError('IMPORT_LINK', 'Unable to preserve article content and links.')
      return sql`(${toUuid(id)}::uuid, ${content}::text, ${JSON.stringify(doc)}::jsonb, ${input.records[i]!.title}::text)`
    }
    // Resolve against the whole selection, including cycles. Preserve IDs,
    // slugs, ordering, translations, authors and visibility. Invalidate the old
    // embedding without dispatching draft text to another service.
    const write = [...indexes, ...updating]
    for (let offset = 0; offset < write.length; offset += BATCH_SIZE) {
      const rows = write
        .slice(offset, offset + BATCH_SIZE)
        .map((index) => linkedBody(index, all.get(index) as KbArticleId))
      const saved = await tx.execute(sql`
        UPDATE ${helpCenterArticles} SET content = v.markdown, content_json = v.doc,title=v.title,
          text_revision=CASE WHEN ${helpCenterArticles.contentJson} IS NOT NULL AND
             (${helpCenterArticles.contentJson} IS DISTINCT FROM v.doc OR ${helpCenterArticles.title} IS DISTINCT FROM v.title OR ${helpCenterArticles.content} IS DISTINCT FROM v.markdown)
             THEN ${helpCenterArticles.textRevision} + 1 ELSE ${helpCenterArticles.textRevision} END,
          updated_at=statement_timestamp(),embedding=NULL,embedding_model=NULL,embedding_updated_at=NULL
        FROM (VALUES ${sql.join(rows, sql`, `)}) AS v(id, markdown, doc,title)
        WHERE ${helpCenterArticles.id} = v.id AND ${helpCenterArticles.publishedAt} IS NULL
        AND ${helpCenterArticles.deletedAt} IS NULL AND ${helpCenterArticles.categoryId}=${toUuid(categoryId)}::uuid
        AND ${helpCenterArticles.principalId}=${toUuid(authorId)}::uuid
        RETURNING ${helpCenterArticles.id}
      `)
      if (getExecuteRows(saved).length !== rows.length)
        throw new ConflictError('IMPORT_LINK', 'Some draft links could not be saved.')
    }
    return articleIds
  }
  return { destination, create }
}
