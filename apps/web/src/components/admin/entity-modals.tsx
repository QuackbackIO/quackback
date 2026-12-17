/**
 * The post, changelog entry and article modals an admin page opens from the
 * URL. Their dialog frames render with the admin layout, so a dialog opens at
 * once; each modal's content (editors, sidebars and their reads) loads inside
 * its frame, behind the frame's spinner. Opening one mounts one dialog.
 *
 * Any admin page opens them, so the post and changelog editors load the
 * product area's strings as they open (the article editor loads its own).
 */
import { lazy } from 'react'
import { useIntl } from 'react-intl'
import type { ArticleId, ChangelogId, PostId } from '@quackback/ids'
import { useUrlModal } from '@/lib/client/hooks/use-url-modal'
import { UrlModalShell } from '@/components/shared/url-modal-shell'
import { FileViewerProvider } from '@/components/shared/files/file-viewer-context'
import { AreaMessages } from '@/components/shared/area-messages'
import type { CurrentUser } from '@/lib/shared/types'

const PostModalContent = lazy(() =>
  import('@/components/admin/feedback/post-modal').then((m) => ({ default: m.PostModalContent }))
)
const ChangelogModalContent = lazy(() =>
  import('@/components/admin/changelog/changelog-modal').then((m) => ({
    default: m.ChangelogModalContent,
  }))
)
const ArticleModalContent = lazy(() =>
  import('@/components/admin/help-center/article-modal').then((m) => ({
    default: m.ArticleModalContent,
  }))
)

export function PostModal({
  postId: urlPostId,
  currentUser,
}: {
  postId: string | undefined
  currentUser: CurrentUser
}) {
  const intl = useIntl()
  const { open, validatedId, close, navigateTo } = useUrlModal<PostId>({
    urlId: urlPostId,
    idPrefix: 'post',
    searchParam: 'post',
  })

  return (
    <UrlModalShell
      open={open}
      onOpenChange={(o) => !o && close()}
      srTitle={intl.formatMessage({
        id: 'admin.shell.entityModals.editPost',
        defaultMessage: 'Edit post',
      })}
      hasValidId={!!validatedId}
    >
      {validatedId && (
        <AreaMessages area="adminProduct">
          {/* Scope pending previews to this post, outside the page outlet. */}
          <FileViewerProvider ownerId={validatedId}>
            <PostModalContent
              postId={validatedId}
              currentUser={currentUser}
              onNavigateToPost={navigateTo}
              onClose={close}
            />
          </FileViewerProvider>
        </AreaMessages>
      )}
    </UrlModalShell>
  )
}

export function ChangelogModal({ entryId: urlEntryId }: { entryId: string | undefined }) {
  const intl = useIntl()
  const { open, validatedId, close } = useUrlModal<ChangelogId>({
    urlId: urlEntryId,
    idPrefix: 'changelog',
    searchParam: 'entry',
  })

  return (
    <UrlModalShell
      open={open}
      onOpenChange={(o) => !o && close()}
      srTitle={intl.formatMessage({
        id: 'admin.shell.entityModals.editChangelogEntry',
        defaultMessage: 'Edit changelog entry',
      })}
      hasValidId={!!validatedId}
    >
      {validatedId && (
        <AreaMessages area="adminProduct">
          <ChangelogModalContent entryId={validatedId} onClose={close} />
        </AreaMessages>
      )}
    </UrlModalShell>
  )
}

export function ArticleModal({ articleId: urlArticleId }: { articleId: string | undefined }) {
  const intl = useIntl()
  const { open, validatedId, close } = useUrlModal<ArticleId>({
    urlId: urlArticleId,
    idPrefix: 'article',
    searchParam: 'article',
  })

  return (
    <UrlModalShell
      open={open}
      onOpenChange={(o) => !o && close()}
      srTitle={intl.formatMessage({
        id: 'admin.shell.entityModals.editArticle',
        defaultMessage: 'Edit article',
      })}
      hasValidId={!!validatedId}
    >
      {validatedId && (
        <AreaMessages area="adminHelpCenter">
          <ArticleModalContent articleId={validatedId} onClose={close} />
        </AreaMessages>
      )}
    </UrlModalShell>
  )
}
