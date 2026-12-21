import { contentJsonToMarkdown } from '@/lib/server/markdown-tiptap'
import type { TiptapContent } from '@/lib/server/db'
import type { ChangelogLinkedPost } from '@/lib/server/domains/changelog/changelog.types'
import type {
  ChangelogInLanguage,
  ChangelogTranslationSummary,
} from '@/lib/server/domains/changelog/changelog-translation-api'

/** Public, stable changelog entry shape for the REST API. */
export function formatChangelogResponse(
  entry: {
    id: string
    title: string
    content: string
    contentJson: TiptapContent | null
    publishedAt: Date | null
    displayDate: Date | null
    createdAt: Date
    updatedAt: Date
    announceOnLauncher: boolean
    locale: string
    featuredImageUrl?: string | null
    segmentIds?: string[]
    categories?: { id: string }[]
    linkedPosts?: ChangelogLinkedPost[]
  },
  languages: {
    /** The entry in the asked language (`?locale=`); its own text without one. */
    text?: ChangelogInLanguage
    translations?: ChangelogTranslationSummary[]
  } = {}
) {
  const text = languages.text
  return {
    id: entry.id,
    title: text?.title ?? entry.title,
    content: contentJsonToMarkdown(
      text ? text.contentJson : entry.contentJson,
      text?.content ?? entry.content
    ),
    language: text?.language ?? entry.locale,
    fellBack: text?.fellBack ?? false,
    publishedAt: entry.publishedAt?.toISOString() || null,
    displayDate: entry.displayDate?.toISOString() || null,
    createdAt: entry.createdAt.toISOString(),
    updatedAt: entry.updatedAt.toISOString(),
    announceOnLauncher: entry.announceOnLauncher,
    featuredImageUrl: entry.featuredImageUrl ?? null,
    categoryIds: entry.categories?.map((c) => c.id) ?? [],
    segmentIds: entry.segmentIds ?? [],
    linkedPosts: (entry.linkedPosts ?? []).map((post) => ({
      id: post.id,
      title: post.title,
      voteCount: post.voteCount,
      status: post.status,
    })),
    translations: languages.translations ?? [],
  }
}
