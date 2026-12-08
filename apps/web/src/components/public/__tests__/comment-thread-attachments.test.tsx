// @vitest-environment happy-dom
/**
 * A comment's files are listed under its words, in the portal thread and in
 * the admin thread (which renders the same component from `toPortalComments`).
 * They are drawn from their stable links; the viewer asks for fresh links for
 * that comment when it opens. A comment without files shows nothing more.
 */
import '@testing-library/jest-dom/vitest'
import { describe, it, expect, afterEach, vi } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { IntlProvider } from 'react-intl'
import { FileViewerContext } from '@/components/shared/files/file-viewer-context'
import type { ViewerFile } from '@/components/shared/files/types'
import type { PublicCommentView } from '@/lib/client/queries/portal-detail'
import type { PostDetails } from '@/lib/shared/types/inbox'
import type { PostCommentId, PostId, PrincipalId } from '@quackback/ids'

const links = vi.hoisted(() => vi.fn())
vi.mock('@/lib/server/functions/post-attachments', () => ({
  getPostAttachmentLinksFn: vi.fn(),
  getCommentAttachmentLinksFn: (...args: unknown[]) => links(...args),
}))
vi.mock('@/lib/server/functions/comments', () => ({
  addReactionFn: vi.fn(),
  removeReactionFn: vi.fn(),
  getCommentPermissionsFn: vi.fn(async () => ({ canEdit: false, canDelete: false })),
}))
vi.mock('@tanstack/react-router', () => ({
  Link: ({ children }: { children: unknown }) => children,
  useNavigate: () => vi.fn(),
  useRouter: () => ({ invalidate: vi.fn() }),
  useRouteContext: (opts?: { select?: (context: never) => unknown }) => {
    const context = {
      settings: { name: 'Acme', brandingData: { logoUrl: null, name: 'Acme' } },
      session: null,
    }
    return opts?.select ? opts.select(context as never) : context
  },
}))
vi.mock('../comment-form', () => ({ CommentForm: () => null }))

import { CommentThread } from '../comment-thread'
import { toPortalComments } from '@/components/admin/feedback/detail/post-utils'

const STABLE = '/api/files/comment/comment_1/file_png'
const attachments = [
  {
    fileId: 'file_png',
    url: STABLE,
    name: 'screen.png',
    contentType: 'image/png',
    size: 2048,
    family: 'image' as const,
    preview: { thumbUrl: `${STABLE}?v=thumb` },
  },
]

const base: PublicCommentView = {
  id: 'comment_1' as PostCommentId,
  content: 'See the screenshot',
  contentJson: null,
  authorName: 'Tess',
  principalId: 'principal_01h00000000000000000000001' as PrincipalId,
  createdAt: new Date('2026-01-01T00:00:00Z'),
  deletedAt: null,
  isRemovedByTeam: false,
  parentId: null,
  isTeamMember: true,
  isEdited: false,
  avatarUrl: null,
  replies: [],
  reactions: [],
}

const opened = vi.fn<(files: ViewerFile[], index: number) => void>()

function renderThread(comments: PublicCommentView[]) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <IntlProvider locale="en" messages={{}} onError={() => {}}>
        <FileViewerContext.Provider value={{ open: opened }}>
          <CommentThread
            postId={'post_01h00000000000000000000000' as PostId}
            comments={comments}
            pinnedCommentId={null}
            allowCommenting
          />
        </FileViewerContext.Provider>
      </IntlProvider>
    </QueryClientProvider>
  )
}

afterEach(() => {
  cleanup()
  links.mockReset()
  opened.mockReset()
})

describe('comment attachments in the thread', () => {
  it("lists a comment's files, drawn from their stable links", async () => {
    const { container } = renderThread([{ ...base, attachments }])
    // The cards are their own chunk, loaded for a comment that has files.
    expect(await screen.findByRole('button', { name: 'Open screen.png' })).toBeInTheDocument()
    expect(container.querySelector('[data-post-attachments] img')).toHaveAttribute(
      'src',
      `${STABLE}?v=thumb`
    )
    expect(links).not.toHaveBeenCalled()
  })

  it('shows nothing for a comment without files', () => {
    for (const comment of [base, { ...base, attachments: [] }]) {
      const { container } = renderThread([comment])
      expect(container.querySelector('[data-post-attachments]')).toBeNull()
      cleanup()
    }
  })

  it('shows a teammate a deleted comment without its files: nothing serves them', async () => {
    const { container } = render(
      <QueryClientProvider client={new QueryClient()}>
        <IntlProvider locale="en" messages={{}} onError={() => {}}>
          <CommentThread
            postId={'post_01h00000000000000000000000' as PostId}
            comments={[
              { ...base, attachments, deletedAt: new Date() },
              { ...base, id: 'comment_2' as PostCommentId, attachments },
            ]}
            pinnedCommentId={null}
            allowCommenting
            isTeamMember
          />
        </IntlProvider>
      </QueryClientProvider>
    )
    // The live comment's cards have loaded, so the deleted one's would have too.
    await screen.findByRole('button', { name: 'Open screen.png' })
    expect(container.querySelectorAll('[data-post-attachments]')).toHaveLength(1)
  })

  it('opens the viewer on links fetched for that comment', async () => {
    links.mockResolvedValue({
      ok: true,
      attachments: [{ fileId: 'file_png', url: '/api/storage/attachments/b.png?read=fresh&exp=1' }],
    })
    renderThread([{ ...base, attachments }])
    fireEvent.click(await screen.findByRole('button', { name: 'Open screen.png' }))
    await waitFor(() => expect(opened).toHaveBeenCalledTimes(1))
    expect(links).toHaveBeenCalledWith({ data: { commentId: 'comment_1' } })
    expect(opened.mock.calls[0]![0][0]!.url).toBe('/api/storage/attachments/b.png?read=fresh&exp=1')
  })

  it("keeps a comment's files on the admin thread", () => {
    const node = {
      ...base,
      postId: 'post_1',
      updatedAt: null,
      deletedByPrincipalId: null,
      isPrivate: false,
      attachments,
      replies: [],
    }
    const [mapped] = toPortalComments({ comments: [node] } as unknown as PostDetails)
    expect(mapped!.attachments).toEqual(attachments)
  })
})
