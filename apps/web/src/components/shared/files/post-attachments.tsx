/**
 * A post's files, read-only, under its words: the same cards a message's
 * files get (`AttachmentList`), opening the same viewer.
 *
 * The cards draw from each file's stable link, which a loader may cache and a
 * page may render: every request for one is checked against the reader. The
 * viewer reads ranges and streams through this origin, so when it opens it is
 * handed links fetched at that moment (`loadLinks`). When that fetch is
 * refused or fails the viewer opens on the stable links instead, which serve
 * the same bytes by redirect.
 *
 * Renders nothing for a post without files. The pages that show a post load
 * this module lazily, and only for a post that has files, so the server
 * function below is imported here and not by them.
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { cn } from '@/lib/shared/utils/cn'
import type { ConversationAttachment } from '@/lib/shared/conversation/types'
import type { AttachmentLinksResult } from '@/lib/shared/files/attachment-links'
import {
  getCommentAttachmentLinksFn,
  getPostAttachmentLinksFn,
} from '@/lib/server/functions/post-attachments'
import { AttachmentList } from './attachment-list'
import { FileViewerContext, useFileViewer, type FileViewerApi } from './file-viewer-context'

export interface PostAttachmentsProps {
  attachments: ConversationAttachment[] | null | undefined
  /** Links for the viewer, fetched as the reader and never cached. */
  loadLinks: () => Promise<AttachmentLinksResult>
  /**
   * Draw the cards from `loadLinks` too. For the widget, whose session is a
   * header an `<img>` cannot send: its stable links would only ever answer as
   * a signed-out visitor.
   */
  drawFromLinks?: boolean
  /** Narrow surfaces (the widget): files render as rows. */
  compact?: boolean
  className?: string
}

async function freshLinks(
  loadLinks: () => Promise<AttachmentLinksResult>
): Promise<ConversationAttachment[] | null> {
  try {
    const result = await loadLinks()
    return result.ok ? result.attachments : null
  } catch {
    return null
  }
}

export function PostAttachments({
  attachments,
  loadLinks,
  drawFromLinks = false,
  compact = false,
  className,
}: PostAttachmentsProps) {
  const viewer = useFileViewer()
  const load = useRef(loadLinks)
  load.current = loadLinks

  const stable = attachments ?? []
  const latest = useRef(stable)
  latest.current = stable
  const ids = stable.map((a) => a.fileId).join(',')
  const [drawn, setDrawn] = useState<{ ids: string; attachments: ConversationAttachment[] } | null>(
    null
  )
  useEffect(() => {
    if (!drawFromLinks || !ids) return
    let current = true
    void freshLinks(load.current).then((fresh) => {
      // On a refusal the stable links are drawn: a public post's still answer.
      if (current) setDrawn({ ids, attachments: fresh ?? latest.current })
    })
    return () => {
      current = false
    }
  }, [drawFromLinks, ids])

  const api = useMemo<FileViewerApi>(
    () => ({
      open: (files, index) => {
        void freshLinks(load.current).then((fresh) => {
          const byId = new Map((fresh ?? []).map((a) => [a.fileId, a]))
          viewer.open(
            files.map((file) => {
              const link = file.fileId ? byId.get(file.fileId) : undefined
              return link ? { ...file, url: link.url, preview: link.preview } : file
            }),
            index
          )
        })
      },
    }),
    [viewer]
  )

  if (stable.length === 0) return null
  const shown = drawFromLinks ? (drawn?.ids === ids ? drawn.attachments : null) : stable
  if (!shown) return null

  return (
    <FileViewerContext.Provider value={api}>
      <div data-post-attachments className={cn(className)}>
        <AttachmentList attachments={shown} compact={compact} />
      </div>
    </FileViewerContext.Provider>
  )
}

/** A post's files for a reader on the browser's session: the portal and the admin. */
export function SessionPostAttachments({
  postId,
  attachments,
  className,
}: {
  postId: string
  attachments: ConversationAttachment[] | null | undefined
  className?: string
}) {
  return (
    <PostAttachments
      attachments={attachments}
      loadLinks={() => getPostAttachmentLinksFn({ data: { postId } })}
      className={className}
    />
  )
}

/** A comment's files for a reader on the browser's session: the portal and the admin. */
export function SessionCommentAttachments({
  commentId,
  attachments,
  className,
}: {
  commentId: string
  attachments: ConversationAttachment[] | null | undefined
  className?: string
}) {
  return (
    <PostAttachments
      attachments={attachments}
      loadLinks={() => getCommentAttachmentLinksFn({ data: { commentId } })}
      className={className}
    />
  )
}
