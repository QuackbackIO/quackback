/**
 * Workspace content-hold signals: hold submissions that contain images or
 * external links. Orthogonal to the author-type requireApproval policy.
 */
import type { JSONContent } from '@tiptap/core'
import type { TiptapContent } from '@/lib/shared/db-types'
import { hasExternalLink, hasImageNode } from '@/lib/server/markdown-tiptap'
import { getBaseUrl } from '@/lib/server/config'

export type ContentHoldReason = 'images' | 'links' | 'images+links'

export interface ContentHoldFlags {
  holdImages?: boolean
  holdLinks?: boolean
}

/**
 * `attachesImage` is whether the submission carries an image or a video as an
 * attached file: held exactly as one inside the text is.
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
  const images = flags.holdImages === true && (attachesImage || hasMediaNode(contentJson))
  const links = flags.holdLinks === true && hasExternalLink(contentJson, fallbackText, origin)
  if (images && links) return 'images+links'
  if (images) return 'images'
  if (links) return 'links'
  return null
}

/**
 * An image or a video in the text. A video is held as an image is: both show
 * the author's own pictures on the public page.
 */
function hasMediaNode(node: JSONContent | null | undefined): boolean {
  return hasImageNode(node) || hasVideoNode(node)
}

function hasVideoNode(node: JSONContent | null | undefined): boolean {
  if (!node || typeof node !== 'object') return false
  if (node.type === 'video') return true
  return Array.isArray(node.content) ? node.content.some(hasVideoNode) : false
}
