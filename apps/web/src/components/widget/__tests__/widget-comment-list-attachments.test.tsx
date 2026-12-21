// @vitest-environment happy-dom
/**
 * The widget lists a comment's files under its words. Its session is a header
 * an `<img>` cannot send, so the cards are drawn from links fetched with that
 * header, for that comment. A comment without files fetches nothing.
 */
import '@testing-library/jest-dom/vitest'
import { describe, it, expect, vi, afterEach } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { IntlProvider } from 'react-intl'
import type { PostCommentId } from '@quackback/ids'
import type { PublicCommentView } from '@/lib/client/queries/portal-detail'

vi.mock('../widget-auth-provider', () => ({
  useWidgetAuth: () => ({ ensureSessionThen: vi.fn(), getSessionVersion: () => 0 }),
}))
vi.mock('@/lib/client/widget-auth', () => ({
  getWidgetAuthHeaders: () => ({ Authorization: 'Bearer widget-session' }),
}))
const links = vi.hoisted(() => vi.fn())
vi.mock('@/lib/server/functions/widget/comments', () => ({
  widgetAddReactionFn: vi.fn(),
  widgetRemoveReactionFn: vi.fn(),
  widgetGetCommentAttachmentLinksFn: (...args: unknown[]) => links(...args),
}))
vi.mock('@/components/ui/rich-text-editor', () => ({ RichTextEditor: () => null }))
vi.mock('@/components/public/comment-content', () => ({
  CommentContent: ({ content }: { content: string }) => <p>{content}</p>,
}))

import { WidgetCommentList } from '../widget-comment-list'

const comment: PublicCommentView = {
  id: 'pcm_1' as PostCommentId,
  content: 'Log attached',
  contentJson: null,
  authorName: 'Ada',
  principalId: 'prn_ada',
  createdAt: '2026-07-30T10:00:00Z',
  deletedAt: null,
  isRemovedByTeam: false,
  parentId: null,
  isTeamMember: false,
  isEdited: false,
  avatarUrl: null,
  replies: [],
  reactions: [],
}
const attachment = {
  fileId: 'file_log',
  url: '/api/files/comment/pcm_1/file_log',
  name: 'app.log',
  contentType: 'text/plain',
  size: 12,
  family: 'text' as const,
}

function renderList(comments: PublicCommentView[]) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <IntlProvider locale="en" messages={{}} onError={() => {}}>
        <WidgetCommentList postId="post_1" comments={comments} pinnedCommentId={null} />
      </IntlProvider>
    </QueryClientProvider>
  )
}

afterEach(() => {
  cleanup()
  links.mockReset()
})

describe('comment attachments in the widget', () => {
  it("draws a comment's files from links fetched with the widget session", async () => {
    links.mockResolvedValue({
      ok: true,
      attachments: [{ ...attachment, url: '/api/storage/attachments/x.log?read=fresh&exp=1' }],
    })
    renderList([{ ...comment, attachments: [attachment] }])
    await waitFor(() => expect(screen.getByText('app.log')).toBeInTheDocument())
    expect(links).toHaveBeenCalledWith({
      data: { commentId: 'pcm_1' },
      headers: { Authorization: 'Bearer widget-session' },
    })
  })

  it('fetches and shows nothing for a comment without files', () => {
    const { container } = renderList([comment])
    expect(container.querySelector('[data-post-attachments]')).toBeNull()
    expect(links).not.toHaveBeenCalled()
  })
})
