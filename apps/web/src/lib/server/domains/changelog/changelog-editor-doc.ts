/**
 * The body a changelog editor opens with. Rows written as Markdown only
 * (imports, direct writes) have no stored document; the editor gets one
 * parsed from the Markdown, so it does not open empty and a save does not
 * replace the text with nothing.
 */
import { markdownToTiptapJson } from '@/lib/server/markdown-tiptap'
import type { TiptapContent } from '@/lib/shared/db-types'

export function editorContentJson(
  contentJson: unknown,
  content: string | null | undefined
): TiptapContent | null {
  if (contentJson) return contentJson as TiptapContent
  return content?.trim() ? markdownToTiptapJson(content) : null
}
