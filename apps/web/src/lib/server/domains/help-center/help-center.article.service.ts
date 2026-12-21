import {
  db,
  helpCenterCategories,
  helpCenterArticles,
  principal,
  eq,
  and,
  isNull,
  sql,
  inArray,
} from '@/lib/server/db'
import type { KbArticleId, KbCategoryId, PrincipalId } from '@quackback/ids'
import { ANONYMOUS_ACTOR, type Actor } from '@/lib/server/policy/types'
import { NotFoundError, ValidationError } from '@/lib/shared/errors'
import { isTeamMember } from '@/lib/shared/roles'
import { markdownToTiptapJson, projectContentJsonToMarkdown } from '@/lib/server/markdown-tiptap'
import { rehostExternalImages } from '@/lib/server/content/rehost-images'
import { promoteInlineFiles } from '@/lib/server/domains/files/files.inline'
import { slugify } from '@/lib/shared/utils/slugify'
import { refreshOpenHelpCenterLanguages } from './help-center-open-languages'
import { uniqueHelpCenterSlug } from './help-center.slug'
import { deleteRedirectRulesForTarget } from './help-center-redirect-rules.service'
import { cancelPendingAutoTranslations, queueUpkeep } from './help-center-translate-jobs'
import { nextTextRevision, touchesTranslatedText } from '@/lib/server/translation/text-revision'
import type {
  HelpCenterArticleWithCategory,
  CreateArticleInput,
  UpdateArticleInput,
} from './help-center.types'
import { generateArticleEmbedding } from './help-center-embedding.service'
import { ensureDefaultHelpCategory } from './help-center.default-category'
import { helpCenterVisibilityConditions } from './help-center-search.service'
import {
  loadApiKeyFeedbackAuthors,
  resolveUserAvatarUrl,
} from '@/lib/server/domains/principals/principal-display'
import { logger } from '@/lib/server/logger'
import { reserveArticleView } from '@/lib/server/utils/anon-rate-limit'
import { canonicalArticleTypeId } from '@/lib/shared/widget/article-ref'

const log = logger.child({ component: 'help-center-articles' })

// ============================================================================
// Articles
// ============================================================================

/**
 * The article with its category and author. `audience: 'public'` is for what
 * the public help center shows (the portal article page and its structured
 * data, widget help, embeds): an article an API key wrote shows the support
 * team with no avatar, or a personal key's creator (see
 * loadApiKeyFeedbackAuthors). The team's views (admin, REST, MCP) keep the
 * key's own name.
 */
export async function resolveArticleWithCategory(
  article: typeof helpCenterArticles.$inferSelect,
  audience: 'team' | 'public' = 'team'
): Promise<HelpCenterArticleWithCategory> {
  const [category, authorRecord] = await Promise.all([
    db.query.helpCenterCategories.findFirst({
      where: eq(helpCenterCategories.id, article.categoryId),
      columns: { id: true, urlId: true, slug: true, name: true },
    }),
    article.principalId
      ? db.query.principal.findFirst({
          where: eq(principal.id, article.principalId),
          columns: {
            id: true,
            displayName: true,
            avatarUrl: true,
            avatarKey: true,
            serviceMetadata: true,
          },
          with: { user: { columns: { image: true, imageKey: true } } },
        })
      : null,
  ])
  const keyAuthor =
    audience === 'public' && authorRecord?.serviceMetadata?.kind === 'api_key'
      ? (await loadApiKeyFeedbackAuthors([authorRecord.id as PrincipalId])).get(
          authorRecord.id as PrincipalId
        )
      : undefined

  return {
    ...article,
    category: category
      ? {
          id: category.id as KbCategoryId,
          urlId: category.urlId,
          slug: category.slug,
          name: category.name,
        }
      : { id: article.categoryId as KbCategoryId, urlId: 0, slug: '', name: 'Unknown' },
    author: keyAuthor
      ? keyAuthor.displayName
        ? { id: keyAuthor.principalId, name: keyAuthor.displayName, avatarUrl: keyAuthor.avatarUrl }
        : null
      : authorRecord?.displayName
        ? {
            id: authorRecord.id as PrincipalId,
            name: authorRecord.displayName,
            avatarUrl: resolveUserAvatarUrl({
              userImage: authorRecord.user?.image,
              userImageKey: authorRecord.user?.imageKey,
              principalAvatarUrl: authorRecord.avatarUrl,
              principalAvatarKey: authorRecord.avatarKey,
            }),
          }
        : null,
  }
}

export async function getArticleById(id: KbArticleId): Promise<HelpCenterArticleWithCategory> {
  const article = await db.query.helpCenterArticles.findFirst({
    where: and(eq(helpCenterArticles.id, id), isNull(helpCenterArticles.deletedAt)),
  })
  if (!article) {
    throw new NotFoundError('ARTICLE_NOT_FOUND', `Article ${id} not found`)
  }
  return resolveArticleWithCategory(article)
}

export async function getArticleBySlug(slug: string): Promise<HelpCenterArticleWithCategory> {
  const article = await db.query.helpCenterArticles.findFirst({
    where: and(eq(helpCenterArticles.slug, slug), isNull(helpCenterArticles.deletedAt)),
  })
  if (!article) {
    throw new NotFoundError('ARTICLE_NOT_FOUND', `Article with slug "${slug}" not found`)
  }
  return resolveArticleWithCategory(article)
}

export async function getPublicArticleByUrlId(
  urlId: number,
  viewer: Actor = ANONYMOUS_ACTOR
): Promise<HelpCenterArticleWithCategory> {
  const rows = await db
    .select({ article: helpCenterArticles })
    .from(helpCenterArticles)
    .innerJoin(helpCenterCategories, eq(helpCenterArticles.categoryId, helpCenterCategories.id))
    .where(
      and(eq(helpCenterArticles.urlId, urlId), ...helpCenterVisibilityConditions('public', viewer))
    )
    .limit(1)
  const article = rows[0]?.article
  if (!article) {
    throw new NotFoundError('ARTICLE_NOT_FOUND', `Article not found`)
  }
  return resolveArticleWithCategory(article, 'public')
}

export async function getPublicArticleById(
  id: KbArticleId,
  viewer: Actor = ANONYMOUS_ACTOR
): Promise<HelpCenterArticleWithCategory> {
  const rows = await db
    .select({ article: helpCenterArticles })
    .from(helpCenterArticles)
    .innerJoin(helpCenterCategories, eq(helpCenterArticles.categoryId, helpCenterCategories.id))
    .where(and(eq(helpCenterArticles.id, id), ...helpCenterVisibilityConditions('public', viewer)))
    .limit(1)
  const article = rows[0]?.article
  if (!article) {
    throw new NotFoundError('ARTICLE_NOT_FOUND', `Article not found`)
  }
  return resolveArticleWithCategory(article, 'public')
}

export async function getPublicArticleBySlug(
  slug: string,
  viewer: Actor = ANONYMOUS_ACTOR
): Promise<HelpCenterArticleWithCategory> {
  // Join the parent category so the shared public predicate
  // (helpCenterVisibilityConditions, the single owner) also enforces
  // category.isPublic and the viewer's segment gate: an article under a
  // private or gated category must not be reachable by slug, and a gated
  // one 404s identically to a missing one.
  const rows = await db
    .select({ article: helpCenterArticles })
    .from(helpCenterArticles)
    .innerJoin(helpCenterCategories, eq(helpCenterArticles.categoryId, helpCenterCategories.id))
    .where(
      and(eq(helpCenterArticles.slug, slug), ...helpCenterVisibilityConditions('public', viewer))
    )
    .limit(1)
  const article = rows[0]?.article
  if (!article) {
    throw new NotFoundError('ARTICLE_NOT_FOUND', `Article not found`)
  }

  return resolveArticleWithCategory(article, 'public')
}

/**
 * Count one view of an article the viewer can open. Only the canonical
 * article page records views (see recordPublicArticleViewFn): lookups by
 * slug serve legacy URLs that redirect there, and embeds, so counting them
 * too would count one visit twice.
 */
export async function recordArticleView(
  id: KbArticleId,
  viewer: Actor = ANONYMOUS_ACTOR
): Promise<void> {
  const visible = db
    .select({ id: helpCenterArticles.id })
    .from(helpCenterArticles)
    .innerJoin(helpCenterCategories, eq(helpCenterArticles.categoryId, helpCenterCategories.id))
    .where(and(eq(helpCenterArticles.id, id), ...helpCenterVisibilityConditions('public', viewer)))
  await db
    .update(helpCenterArticles)
    .set({ viewCount: sql`${helpCenterArticles.viewCount} + 1` })
    .where(inArray(helpCenterArticles.id, visible))
}

/**
 * A visitor's view of an article, from the help center page or the widget.
 * Counted once per article per address an hour, within a per-address cap
 * (reserveArticleView), so reloads and a scripted loop do not inflate the
 * popular list. `articleRef` is the id the client sent; anything that is not
 * an article id is ignored. Returns whether the view was counted.
 */
export async function countPublicArticleView(
  articleRef: string,
  clientIp: string,
  viewer: Actor = ANONYMOUS_ACTOR
): Promise<boolean> {
  const id = canonicalArticleTypeId(articleRef)
  if (!id) return false
  if (!(await reserveArticleView(clientIp, id))) return false
  await recordArticleView(id as KbArticleId, viewer)
  return true
}

// Fallback slug base for article titles that romanize to nothing (see
// uniqueHelpCenterSlug). 'article', 'article-2', ...
const FALLBACK_ARTICLE_SLUG = 'article'

const findArticleSlugConflict = (slug: string) =>
  db.query.helpCenterArticles.findFirst({
    where: eq(helpCenterArticles.slug, slug),
    columns: { id: true },
  })

/** An article can only be filed in a category that exists and is not deleted. */
async function assertLiveCategory(categoryId: KbCategoryId): Promise<void> {
  const category = await db.query.helpCenterCategories.findFirst({
    where: and(eq(helpCenterCategories.id, categoryId), isNull(helpCenterCategories.deletedAt)),
    columns: { id: true },
  })
  if (!category) throw new ValidationError('VALIDATION_ERROR', 'Category not found')
}

export async function createArticle(
  input: CreateArticleInput,
  principalId: PrincipalId,
  authorPrincipalId?: PrincipalId
): Promise<HelpCenterArticleWithCategory> {
  const title = input.title?.trim()
  const content = input.content?.trim()
  if (!title) throw new ValidationError('VALIDATION_ERROR', 'Title is required')
  if (!content) throw new ValidationError('VALIDATION_ERROR', 'Content is required')

  let effectivePrincipalId: PrincipalId
  if (authorPrincipalId !== undefined) {
    const author = await db.query.principal.findFirst({
      where: eq(principal.id, authorPrincipalId),
      columns: { id: true, role: true, type: true },
    })
    if (!author) throw new ValidationError('VALIDATION_ERROR', 'Author not found')
    if (author.type !== 'user' || !isTeamMember(author.role))
      throw new ValidationError('VALIDATION_ERROR', 'Author must be a team member')
    effectivePrincipalId = authorPrincipalId
  } else {
    // Service principals (API keys) have no human identity and cannot be article bylines.
    // Require an explicit authorId instead of silently using the API key as the author.
    const caller = await db.query.principal.findFirst({
      where: eq(principal.id, principalId),
      columns: { type: true },
    })
    if (caller?.type !== 'user') {
      throw new ValidationError(
        'VALIDATION_ERROR',
        'Service principals must provide an explicit authorId'
      )
    }
    effectivePrincipalId = principalId
  }
  const slug = await uniqueHelpCenterSlug(
    input.slug?.trim() || slugify(title),
    FALLBACK_ARTICLE_SLUG,
    findArticleSlugConflict
  )

  // Only the team writes articles: any staged upload may be shown.
  const promoted = await promoteInlineFiles(input.contentJson ?? markdownToTiptapJson(content), {
    contentType: 'help-center',
    sender: { principalId, canAttachAnyFile: true },
  })
  // The rest of the write runs inside: its failure deletes the copies made.
  const article = await promoted.run(async (parsedContentJson) => {
    const contentJson = await rehostExternalImages(parsedContentJson, {
      contentType: 'help-center',
      principalId,
    })
    // No category picked (a first article in an empty help center): file it
    // under General rather than refusing the save.
    const chosen = input.categoryId?.trim() as KbCategoryId | undefined
    if (chosen) await assertLiveCategory(chosen)
    const { getMainLanguage } = await import('@/lib/server/domains/settings/settings.service')
    const mainLanguage = await getMainLanguage()
    const categoryId = chosen || (await ensureDefaultHelpCategory(db, mainLanguage))
    const [inserted] = await db
      .insert(helpCenterArticles)
      .values({
        categoryId,
        locale: mainLanguage,
        title,
        // Store the markdown projection of the canonical contentJson so the
        // article list endpoint (which omits contentJson) still serves images.
        content: projectContentJsonToMarkdown(contentJson, content),
        contentJson,
        slug,
        principalId: effectivePrincipalId,
        position: input.position ?? null,
        description: input.description?.trim() || null,
        segmentIds: input.segmentIds ?? [],
      })
      .returning()
    return inserted
  })

  const resolved = await resolveArticleWithCategory(article)

  // Fire-and-forget: generate embedding for the new article
  generateArticleEmbedding(article.id, title, content, resolved.category?.name).catch((err) =>
    log.error({ article_id: article.id, err }, 'article embedding generation failed')
  )

  return resolved
}

export async function updateArticle(
  id: KbArticleId,
  input: UpdateArticleInput,
  authorPrincipalId?: PrincipalId,
  /** Who is writing, for the uploads the body may show (as `createArticle`'s caller). */
  writerPrincipalId?: PrincipalId
): Promise<HelpCenterArticleWithCategory> {
  const updateData: Partial<typeof helpCenterArticles.$inferInsert> = { updatedAt: new Date() }
  if (input.title !== undefined) updateData.title = input.title.trim()
  const bodySent = input.content !== undefined || input.contentJson !== undefined
  const existing = bodySent
    ? await db.query.helpCenterArticles.findFirst({
        where: eq(helpCenterArticles.id, id),
        columns: { contentJson: true },
      })
    : undefined
  // Only the team writes articles: any staged upload may be shown.
  const promoted = await promoteInlineFiles(
    bodySent ? (input.contentJson ?? markdownToTiptapJson((input.content ?? '').trim())) : null,
    {
      contentType: 'help-center',
      sender: { principalId: writerPrincipalId ?? null, canAttachAnyFile: true },
      previous: existing?.contentJson,
    }
  )
  // The rest of the write runs inside: its failure deletes the copies made.
  const updated = await promoted.run(async (parsed) => {
    if (bodySent) {
      const contentJson = await rehostExternalImages(parsed!, {
        contentType: 'help-center',
      })
      updateData.contentJson = contentJson
      updateData.content = projectContentJsonToMarkdown(contentJson, input.content?.trim() ?? '')
    }
    if (input.categoryId !== undefined) {
      await assertLiveCategory(input.categoryId as KbCategoryId)
      updateData.categoryId = input.categoryId as KbCategoryId
    }
    if (input.slug !== undefined)
      updateData.slug = await uniqueHelpCenterSlug(
        input.slug.trim(),
        FALLBACK_ARTICLE_SLUG,
        findArticleSlugConflict,
        id
      )
    if (input.position !== undefined) updateData.position = input.position
    if (input.description !== undefined) updateData.description = input.description?.trim() || null
    if (input.segmentIds !== undefined) updateData.segmentIds = input.segmentIds
    return db.transaction(async (tx) => {
      if (authorPrincipalId !== undefined) {
        const author = await tx.query.principal.findFirst({
          where: eq(principal.id, authorPrincipalId),
          columns: { id: true, role: true, type: true },
        })
        if (!author) throw new ValidationError('VALIDATION_ERROR', 'Author not found')
        if (author.type !== 'user')
          throw new ValidationError('VALIDATION_ERROR', 'Author must be a team member')
        if (!isTeamMember(author.role)) {
          // Allow re-asserting a former human team member who already owns the article.
          // Both reads are inside the transaction so a concurrent author reassignment
          // cannot slip between the role check and the ownership check.
          const existing = await tx.query.helpCenterArticles.findFirst({
            where: eq(helpCenterArticles.id, id),
            columns: { principalId: true },
          })
          if (existing?.principalId !== authorPrincipalId) {
            throw new ValidationError('VALIDATION_ERROR', 'Author must be a team member')
          }
        }
        updateData.principalId = authorPrincipalId
      }

      const [row] = await tx
        .update(helpCenterArticles)
        .set({ ...updateData, textRevision: nextTextRevision(helpCenterArticles, updateData) })
        .where(and(eq(helpCenterArticles.id, id), isNull(helpCenterArticles.deletedAt)))
        .returning()

      if (!row) throw new NotFoundError('ARTICLE_NOT_FOUND', `Article ${id} not found`)
      return row
    })
  })

  const resolved = await resolveArticleWithCategory(updated)

  if (touchesTranslatedText(input)) queueUpkeep(updated)

  // Fire-and-forget: re-generate embedding when title or content changed
  if (input.title || input.content || input.contentJson !== undefined) {
    generateArticleEmbedding(id, resolved.title, resolved.content, resolved.category?.name).catch(
      (err) => log.error({ article_id: id, err }, 'article embedding generation failed')
    )
  }

  return resolved
}

export async function publishArticle(id: KbArticleId): Promise<HelpCenterArticleWithCategory> {
  const [updated] = await db
    .update(helpCenterArticles)
    .set({ publishedAt: new Date(), updatedAt: new Date() })
    .where(and(eq(helpCenterArticles.id, id), isNull(helpCenterArticles.deletedAt)))
    .returning()
  if (!updated) throw new NotFoundError('ARTICLE_NOT_FOUND', `Article ${id} not found`)
  const resolved = await resolveArticleWithCategory(updated)

  await refreshOpenHelpCenterLanguages()
  queueUpkeep(updated)

  return resolved
}

export async function unpublishArticle(id: KbArticleId): Promise<HelpCenterArticleWithCategory> {
  const [updated] = await db
    .update(helpCenterArticles)
    .set({ publishedAt: null, updatedAt: new Date() })
    .where(and(eq(helpCenterArticles.id, id), isNull(helpCenterArticles.deletedAt)))
    .returning()
  if (!updated) throw new NotFoundError('ARTICLE_NOT_FOUND', `Article ${id} not found`)
  return resolveArticleWithCategory(updated)
}

export async function deleteArticle(id: KbArticleId): Promise<void> {
  const result = await db
    .update(helpCenterArticles)
    .set({ deletedAt: new Date() })
    .where(and(eq(helpCenterArticles.id, id), isNull(helpCenterArticles.deletedAt)))
    .returning()

  if (result.length === 0) {
    throw new NotFoundError('ARTICLE_NOT_FOUND', `Article ${id} not found`)
  }

  // No DB-level FK on redirect rules (polymorphic target) -- remove any rule
  // pointing at this article explicitly (domains/languages §2).
  await deleteRedirectRulesForTarget('article', id)
  // Nothing left to translate.
  await cancelPendingAutoTranslations(id)
}

export async function restoreArticle(id: KbArticleId): Promise<HelpCenterArticleWithCategory> {
  log.debug({ article_id: id }, 'restore article')
  const article = await db.query.helpCenterArticles.findFirst({
    where: eq(helpCenterArticles.id, id),
  })

  if (!article) {
    throw new NotFoundError('ARTICLE_NOT_FOUND', `Article ${id} not found`)
  }

  if (!article.deletedAt) {
    throw new ValidationError('VALIDATION_ERROR', 'Article is not deleted')
  }

  const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000)
  if (new Date(article.deletedAt) < thirtyDaysAgo) {
    throw new ValidationError(
      'RESTORE_EXPIRED',
      'Articles can only be restored within 30 days of deletion'
    )
  }

  const [restored] = await db
    .update(helpCenterArticles)
    .set({ deletedAt: null, updatedAt: new Date() })
    .where(eq(helpCenterArticles.id, id))
    .returning()

  if (!restored) {
    throw new NotFoundError('ARTICLE_NOT_FOUND', `Article ${id} not found`)
  }

  if (restored.publishedAt) await refreshOpenHelpCenterLanguages()
  return resolveArticleWithCategory(restored)
}
