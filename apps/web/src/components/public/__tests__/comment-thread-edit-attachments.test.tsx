// @vitest-environment happy-dom
/**
 * Editing a comment's words leaves its files alone: the save sends no set
 * unless the files were changed, so a file added or removed elsewhere since
 * the edit opened is neither dropped nor refused. Removing a file sends the
 * whole remaining set.
 */
import { describe, it, expect, afterEach, vi } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor, act } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { IntlProvider } from 'react-intl'
import type { PublicCommentView } from '@/lib/client/queries/portal-detail'
import type { PostCommentId, PostId, PrincipalId } from '@quackback/ids'

type Doc = { json(): unknown; markdown(): string }
const editor = vi.hoisted(() => ({ onDocumentChange: null as ((d: Doc) => void) | null }))
const edits = vi.hoisted(() => [] as unknown[])

vi.mock('@/components/ui/rich-text-editor', () => ({
  RichTextEditor: (props: { onDocumentChange?: (d: Doc) => void }) => {
    editor.onDocumentChange = props.onDocumentChange ?? null
    return <div data-testid="editor" />
  },
}))
vi.mock('@/lib/server/functions/comments', () => ({
  addReactionFn: vi.fn(),
  removeReactionFn: vi.fn(),
  getCommentPermissionsFn: vi.fn(async () => ({ canEdit: true, canDelete: true })),
}))
vi.mock('@/lib/client/mutations/portal-comments', () => ({
  useEditComment: () => ({
    isPending: false,
    mutateAsync: async (input: unknown) => {
      edits.push(input)
    },
  }),
}))
vi.mock('@/lib/client/mutations/moderation', () => ({
  useApproveComment: () => ({ isPending: false, mutate: vi.fn() }),
  useRejectComment: () => ({ isPending: false, mutate: vi.fn() }),
}))
vi.mock('@tanstack/react-router', () => ({
  Link: ({ children }: { children: unknown }) => children,
  useNavigate: () => vi.fn(),
  useRouter: () => ({ invalidate: vi.fn() }),
  useRouteContext: (opts?: { select?: (context: never) => unknown }) => {
    const context = { settings: { name: 'Acme', brandingData: null }, session: null }
    return opts?.select ? opts.select(context as never) : context
  },
}))
vi.mock('../comment-form', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../comment-form')>()),
  CommentForm: () => null,
}))
vi.mock('@/components/shared/files/file-viewer-context', () => ({
  useFileViewer: () => ({ open: vi.fn() }),
}))
vi.mock('@/lib/client/hooks/use-file-upload', () => {
  const upload = vi.fn()
  return { useAgentFileUpload: () => ({ upload }), usePortalFileUpload: () => ({ upload }) }
})

const { CommentThread } = await import('../comment-thread')
await import('@/components/shared/files/owner-attachments-field')

afterEach(() => {
  cleanup()
  edits.length = 0
})

const AUTHOR = 'principal_01h00000000000000000000000' as PrincipalId
const file = (id: string, name: string) => ({
  fileId: id,
  url: `/api/files/comment/comment_a/${id}`,
  name,
  contentType: 'text/plain',
  size: 3,
  family: 'text' as const,
})

function comment(attachments: ReturnType<typeof file>[]): PublicCommentView {
  return {
    id: 'comment_a' as PostCommentId,
    content: 'Mine',
    contentJson: null,
    authorName: 'Ada',
    principalId: AUTHOR,
    createdAt: new Date('2026-01-01T00:00:00Z'),
    deletedAt: null,
    isRemovedByTeam: false,
    parentId: null,
    isTeamMember: false,
    isEdited: false,
    avatarUrl: null,
    replies: [],
    reactions: [],
    attachments,
  } as PublicCommentView
}

function thread(c: PublicCommentView) {
  return (
    <QueryClientProvider client={new QueryClient()}>
      <IntlProvider locale="en" messages={{}} onError={() => {}}>
        <CommentThread
          postId={'post_01h00000000000000000000000' as PostId}
          comments={[c]}
          allowCommenting
          user={{ name: 'Ada', email: 'ada@example.com', principalId: AUTHOR }}
          attachFrom="portal"
        />
      </IntlProvider>
    </QueryClientProvider>
  )
}

async function openEdit() {
  fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
  await screen.findByTestId('editor')
  act(() =>
    editor.onDocumentChange!({
      json: () => ({ type: 'doc', content: [] }),
      markdown: () => 'Mine, reworded',
    })
  )
}

describe("editing a comment's words", () => {
  it('sends no files when only the words changed', async () => {
    render(thread(comment([file('file_a', 'a.txt')])))
    await openEdit()
    await screen.findByText('a.txt')
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() => expect(edits).toHaveLength(1))
    expect(edits[0]).toMatchObject({ content: 'Mine, reworded' })
    expect((edits[0] as { attachments?: unknown }).attachments).toBeUndefined()
  })

  it('opens on the files the comment has now, and sends the rest when one is removed', async () => {
    const { rerender } = render(thread(comment([file('file_a', 'a.txt')])))
    await openEdit()
    await screen.findByText('a.txt')

    // A file was added elsewhere while the edit was open.
    rerender(thread(comment([file('file_a', 'a.txt'), file('file_b', 'b.txt')])))
    expect(await screen.findByText('b.txt')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Remove a.txt' }))
    await waitFor(() => expect(screen.queryByText('a.txt')).toBeNull())
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() => expect(edits).toHaveLength(1))
    expect(edits[0]).toMatchObject({ attachments: [{ fileId: 'file_b' }] })
  })
})
