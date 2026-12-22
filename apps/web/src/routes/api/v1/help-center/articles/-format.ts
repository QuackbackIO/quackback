import { contentJsonToMarkdown } from '@/lib/server/markdown-tiptap'
import type { HelpCenterArticleWithCategory } from '@/lib/server/domains/help-center/help-center.types'

// Lists and writes expose the same base fields as the detail route.
export function formatArticle(article: HelpCenterArticleWithCategory, manages = false) {
  return {
    id: article.id,
    position: article.position,
    ...(manages ? { segmentIds: article.segmentIds } : {}),
    locale: article.locale,
    slug: article.slug,
    title: article.title,
    description: article.description,
    // Render markdown from the canonical contentJson so images survive; falls
    // back to the stored column for legacy rows and the lightweight list query.
    content: contentJsonToMarkdown(article.contentJson, article.content),
    publishedAt: article.publishedAt?.toISOString() || null,
    viewCount: article.viewCount,
    helpfulCount: article.helpfulCount,
    notHelpfulCount: article.notHelpfulCount,
    createdAt: article.createdAt.toISOString(),
    updatedAt: article.updatedAt.toISOString(),
    category: article.category,
    author: article.author,
  }
}
