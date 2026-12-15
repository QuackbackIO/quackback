// @vitest-environment happy-dom
/**
 * The admin post modal leaves the post's files alone when only its words are
 * edited: an admin saving a title change sends no set, so a file the author
 * added or removed since the modal opened is neither dropped nor refused. The
 * modal opens on the files the post has now when they change on the server,
 * and removing one sends the whole remaining set.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { renderInEnglish } from '@/test/english-intl'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { Suspense, type ReactNode } from 'react'
import {
  Outlet,
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  useRouterState,
} from '@tanstack/react-router'
import type { PostId } from '@quackback/ids'
import { PERMISSIONS } from '@/lib/shared/permissions'

// The modal's heavy children, reduced to render counters: each renders
// whenever the modal content does.
const updates = vi.hoisted(() => [] as unknown[])
vi.mock('@/lib/client/mutations', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/client/mutations')>()),
  useUpdatePost: () => ({
    isPending: false,
    mutateAsync: async (input: unknown) => {
      updates.push(input)
    },
  }),
}))
vi.mock('@/components/shared/files/file-viewer-context', () => ({
  useFileViewer: () => ({ open: vi.fn() }),
}))
vi.mock('@/lib/client/hooks/use-file-upload', () => {
  const upload = vi.fn()
  return { useAgentFileUpload: () => ({ upload }), usePortalFileUpload: () => ({ upload }) }
})
vi.mock('@/components/ui/rich-text-editor', () => ({
  RichTextEditor: () => <div data-testid="editor" />,
}))
vi.mock('@/components/public/post-detail/metadata-sidebar', () => ({
  MetadataSidebar: () => null,
  MetadataSidebarSkeleton: () => null,
  ManagePostActions: () => null,
}))
vi.mock('@/components/public/post-detail/comments-section', () => ({
  CommentsSection: () => null,
  CommentsSectionSkeleton: () => null,
}))
vi.mock('@/components/admin/feedback/merge-section', () => ({
  MergeActions: () => null,
  MergeInfoBanner: () => null,
  MergeOthersDialog: () => null,
}))
vi.mock('@/components/admin/feedback/ai-summary-card', () => ({ AiSummaryCard: () => null }))
vi.mock('@/components/admin/feedback/similar-posts-card', () => ({
  SimilarPostsCard: () => null,
}))
vi.mock('@/components/admin/feedback/detail/post-activity-timeline', () => ({
  PostActivityTimeline: () => null,
}))
vi.mock('@/components/admin/feedback/customer-context-panel', () => ({
  CustomerContextPanel: () => null,
}))
vi.mock('@/components/public/post-detail/delete-post-dialog', () => ({
  DeletePostDialog: () => null,
}))
vi.mock('@/components/shared/url-modal-shell', () => ({
  UrlModalShell: ({ children, hasValidId }: { children: ReactNode; hasValidId: boolean }) =>
    hasValidId ? <Suspense fallback={null}>{children}</Suspense> : null,
}))
vi.mock('@/components/shared/modal-header', () => ({
  ModalHeader: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}))
vi.mock('@/components/shared/modal-footer', () => ({
  ModalFooter: ({
    onSubmit,
    submitDisabled,
  }: {
    onSubmit: () => void
    submitDisabled?: boolean
  }) => (
    <button type="button" disabled={submitDisabled} onClick={onSubmit}>
      Save changes
    </button>
  ),
}))

const { PostModal } = await import('@/components/admin/entity-modals')
// The content chunk the modal loads on open, imported ahead so opening does
// not wait on its transform.
await import('../post-modal')
await import('@/components/shared/files/owner-attachments-field')
const { adminQueries } = await import('@/lib/client/queries/admin')
const { postOwnerQueries } = await import('@/lib/client/queries/post-owner')
const { mergeSuggestionQueries } = await import('@/lib/client/queries/signals')
const { postExternalLinksQuery } = await import('@/lib/client/hooks/use-post-external-links-query')

const POST = 'post_01h455vb4pex5vsknk084sn02q' as PostId
const USER = { name: 'Admin', email: 'admin@example.com', principalId: 'principal_admin' }

const file = (id: string, name: string) => ({
  fileId: id,
  url: `/api/files/post/${POST}/${id}`,
  name,
  contentType: 'text/plain',
  size: 3,
  family: 'text',
})

function seededClient(attachments: ReturnType<typeof file>[]) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  client.setQueryData(adminQueries.postDetail(POST).queryKey, {
    attachments,
    id: POST,
    title: 'A post',
    content: 'Body',
    contentJson: null,
    statusId: null,
    voteCount: 0,
    hasVoted: false,
    principalId: 'principal_author',
    ownerPrincipalId: null,
    authorName: 'Author',
    authorEmail: null,
    createdAt: new Date('2026-01-01T00:00:00Z'),
    updatedAt: new Date('2026-01-01T00:00:00Z'),
    deletedAt: null,
    eta: null,
    board: { id: 'board_1', name: 'Board', slug: 'board' },
    tags: [],
    comments: [],
    pinnedComment: null,
    pinnedCommentId: null,
    moderationState: 'published',
    summaryJson: null,
    summaryUpdatedAt: null,
  } as never)
  client.setQueryData(adminQueries.tags().queryKey, [])
  client.setQueryData(adminQueries.statuses().queryKey, [])
  client.setQueryData(adminQueries.boards().queryKey, [])
  client.setQueryData(postOwnerQueries.candidates().queryKey, [])
  client.setQueryData(mergeSuggestionQueries.forPost(POST).queryKey, [])
  client.setQueryData(postExternalLinksQuery(POST).queryKey, { links: [], trackers: [] })
  return client
}

/** Mounts the modal the way the admin layout does: from the URL's `post`. */
function AdminProbe() {
  const postId = useRouterState({
    select: (s) => (s.location.search as { post?: string }).post,
  })
  return postId ? <PostModal postId={postId} currentUser={USER} /> : null
}

function buildRouter() {
  const rootRoute = createRootRoute({ component: () => <Outlet /> })
  const adminRoute = createRoute({
    getParentRoute: () => rootRoute as never,
    path: '/admin',
    validateSearch: (search: Record<string, unknown>) => ({
      ...(typeof search.post === 'string' && { post: search.post }),
      ...(typeof search.sort === 'string' && { sort: search.sort }),
    }),
    // A fresh context object on every navigation, like the real beforeLoad.
    beforeLoad: () => ({
      principal: { role: 'admin' },
      permissions: [
        PERMISSIONS.POST_VIEW_PRIVATE,
        PERMISSIONS.POST_SET_OWNER,
        PERMISSIONS.INTEGRATION_MANAGE,
      ],
    }),
    component: AdminProbe,
  })
  return createRouter({
    routeTree: rootRoute.addChildren([adminRoute as never]),
    history: createMemoryHistory({ initialEntries: [`/admin?post=${POST}`] }),
  })
}

afterEach(() => {
  cleanup()
  updates.length = 0
})

function open(client: QueryClient) {
  renderInEnglish(
    <QueryClientProvider client={client}>
      <RouterProvider router={buildRouter() as never} />
    </QueryClientProvider>
  )
}

describe('the post modal and the post files', () => {
  it('sends no files when only the title changed', async () => {
    open(seededClient([file('file_a', 'a.txt')]))
    await screen.findByText('a.txt')
    fireEvent.change(screen.getByPlaceholderText("What's the feedback about?"), {
      target: { value: 'A better title' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))

    await waitFor(() => expect(updates).toHaveLength(1))
    expect(updates[0]).toMatchObject({ title: 'A better title' })
    expect((updates[0] as { attachments?: unknown }).attachments).toBeUndefined()
  })

  it('opens on the files the post has now, and sends the rest when one is removed', async () => {
    const client = seededClient([file('file_a', 'a.txt')])
    open(client)
    await screen.findByText('a.txt')

    // The author added a file while the modal was open; a refetch brings it.
    await act(async () =>
      client.setQueryData(adminQueries.postDetail(POST).queryKey, (old) =>
        old
          ? ({
              ...old,
              attachments: [file('file_a', 'a.txt'), file('file_b', 'b.txt')],
            } as typeof old)
          : old
      )
    )
    expect(await screen.findByText('b.txt')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Remove a.txt' }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save changes' })).toBeEnabled())
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))

    await waitFor(() => expect(updates).toHaveLength(1))
    expect(updates[0]).toMatchObject({ attachments: [{ fileId: 'file_b' }] })
  })
})
