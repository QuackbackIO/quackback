/**
 * Workspace content-hold signals: hold submissions that contain images or
 * external links. Orthogonal to the author-type requireApproval policy.
 */
import type { TiptapContent } from '@/lib/shared/db-types'
import { hasExternalLink, hasImageNode } from '@/lib/server/markdown-tiptap'
import { getBaseUrl } from '@/lib/server/config'

export type ContentHoldReason = 'images' | 'links' | 'images+links'

export interface ContentHoldFlags {
  holdImages?: boolean
  holdLinks?: boolean
}

/**
 * `attachesImage` is whether the submission carries an image as an attached
 * file: held exactly as an image inside the text is.
 */
export function contentHoldReason(
  flags: ContentHoldFlags | undefined,
  contentJson: TiptapContent | null | undefined,
  fallbackText?: string,
  attachesImage = false
): ContentHoldReason | null {
  if (!flags) return null
  const origin = (() => {
    try {
      return getBaseUrl()
    } catch {
      return undefined
    }
  })()
  const images = flags.holdImages === true && (attachesImage || hasImageNode(contentJson))
  const links = flags.holdLinks === true && hasExternalLink(contentJson, fallbackText, origin)
  if (images && links) return 'images+links'
  if (images) return 'images'
  if (links) return 'links'
  return null
}
