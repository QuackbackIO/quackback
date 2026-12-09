import { queryOptions } from '@tanstack/react-query'
import { listAssistantDocumentsFn } from '@/lib/server/functions/assistant-documents'
import { listSnippetsFn } from '@/lib/server/functions/assistant-snippets'
import {
  listWebsiteDropNoticesFn,
  listWebsitesFn,
} from '@/lib/server/functions/assistant-web-sources'

const STALE_TIME = 30 * 1000
/** How often the documents list is reread while a file is still being read. */
export const DOCUMENTS_POLL_MS = 3000
/** How often the websites list is reread while a website is syncing. */
export const WEBSITES_POLL_MS = 5000

export const assistantKnowledgeKeys = {
  documents: () => ['assistant', 'knowledge', 'documents'] as const,
  snippets: () => ['assistant', 'knowledge', 'snippets'] as const,
  websites: () => ['assistant', 'knowledge', 'websites'] as const,
  websiteDropNotices: () => ['assistant', 'knowledge', 'website-drop-notices'] as const,
}

/** The Knowledge tab's libraries: uploaded documents, snippets and websites. */
export const assistantKnowledgeQueries = {
  /** Rereads every few seconds while any document, or replacement file, is still being read. */
  documents: () =>
    queryOptions({
      queryKey: assistantKnowledgeKeys.documents(),
      queryFn: () => listAssistantDocumentsFn(),
      staleTime: STALE_TIME,
      refetchInterval: (query) =>
        query.state.data?.some(
          (doc) => doc.status === 'processing' || doc.replacementFileName !== null
        )
          ? DOCUMENTS_POLL_MS
          : false,
    }),

  snippets: () =>
    queryOptions({
      queryKey: assistantKnowledgeKeys.snippets(),
      queryFn: () => listSnippetsFn(),
      staleTime: STALE_TIME,
    }),

  /** Rereads every few seconds while any website is syncing. */
  websites: () =>
    queryOptions({
      queryKey: assistantKnowledgeKeys.websites(),
      queryFn: () => listWebsitesFn(),
      staleTime: STALE_TIME,
      refetchInterval: (query) =>
        query.state.data?.some((site) => site.syncing) ? WEBSITES_POLL_MS : false,
    }),

  /** Websites removed after their crawl found nothing new; reread when the websites list changes. */
  websiteDropNotices: () =>
    queryOptions({
      queryKey: assistantKnowledgeKeys.websiteDropNotices(),
      queryFn: () => listWebsiteDropNoticesFn(),
      staleTime: STALE_TIME,
    }),
}
