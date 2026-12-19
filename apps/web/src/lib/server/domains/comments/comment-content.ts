/**
 * Canonical write pipeline for comment bodies: sanitize, promote uploaded
 * files shown inline, rehost, project.
 */
import { sanitizeTiptapContent } from '@/lib/server/sanitize-tiptap'
import {
  hasImageNode,
  markdownToTiptapJson,
  projectContentJsonToMarkdown,
} from '@/lib/server/markdown-tiptap'
import { rehostExternalImages } from '@/lib/server/content/rehost-images'
import { promoteInlineFiles, type PromotedContent } from '@/lib/server/domains/files/files.inline'
import type { AttachmentSender } from '@/lib/server/domains/files/files.service'
import type { TiptapContent } from '@/lib/shared/db-types'

export async function prepareCommentContent(opts: {
  content: string
  contentJson?: TiptapContent | null
  authorIsTeamMember: boolean
  principalId?: string
  /** Fresh rehosts to discard if a new comment fails to save. */
  uploadedKeys?: string[]
  /** Who is writing, for uploaded files the body shows inline. */
  sender: AttachmentSender
  /** The body as stored before an edit; file URLs it had pass through. */
  previous?: TiptapContent | null
  /** Strip file URLs it can't keep instead of refusing (text carried over from elsewhere). */
  unusableFiles?: 'refuse' | 'strip'
}): Promise<{
  content: string
  contentJson: TiptapContent
  /** The copies made of uploads the body shows: discard if the write fails, else commit. */
  inlineCopies: Pick<PromotedContent<TiptapContent>, 'discard' | 'committed'>
}> {
  const sanitized = sanitizeTiptapContent(opts.contentJson ?? markdownToTiptapJson(opts.content), {
    restrictImagesToTrustedOrigins: !opts.authorIsTeamMember,
    keepPipelineMedia: true,
  })
  const inlineCopies = await promoteInlineFiles(sanitized, {
    contentType: 'comment',
    sender: opts.sender,
    previous: opts.previous,
    unusable: opts.unusableFiles,
  })
  const promoted = inlineCopies.content
  const contentJson = await rehostExternalImages(promoted, {
    contentType: 'comment',
    principalId: opts.principalId,
    uploadedKeys: opts.uploadedKeys,
  })
  const content =
    hasImageNode(contentJson) || promoted !== sanitized
      ? projectContentJsonToMarkdown(contentJson, opts.content)
      : opts.content
  return { content, contentJson, inlineCopies }
}
