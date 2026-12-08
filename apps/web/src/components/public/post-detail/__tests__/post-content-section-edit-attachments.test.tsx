// @vitest-environment happy-dom
/**
 * The portal post edit leaves the post's files alone when only its words
 * change, opens on the files the post has now when they change elsewhere,
 * and sends the whole set once one is removed.
 */
import '@testing-library/jest-dom/vitest'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { IntlProvider } from 'react-intl'

vi.mock('@/components/ui/rich-text-editor', () => ({
  RichTextEditor: () => <div data-testid="editor" />,
}))
vi.mock('../similar-posts-section', () => ({ SimilarPostsSection: () => null }))
vi.mock('../post-actions-menu', () => ({ PostActionsMenu: () => null }))
vi.mock('@/components/public/post-content', () => ({ PostContent: () => null }))
vi.mock('@/components/shared/files/file-viewer-context', () => ({
  useFileViewer: () => ({ open: vi.fn() }),
}))
vi.mock('@/lib/client/hooks/use-file-upload', () => {
  const upload = vi.fn()
  return { useAgentFileUpload: () => ({ upload }), usePortalFileUpload: () => ({ upload }) }
})

const { PostContentSection } = await import('../post-content-section')
await import('@/components/shared/files/owner-attachments-field')

type Post = Parameters<typeof PostContentSection>[0]['post']

const file = (id: string, name: string) => ({
  fileId: id,
  url: `/api/files/post/post_1/${id}`,
  name,
  contentType: 'text/plain',
  size: 3,
  family: 'text',
})
const post = (attachments: ReturnType<typeof file>[]) =>
  ({
    id: 'post_1',
    title: 'Crash on start',
    content: 'Diagnostics attached.',
    contentJson: null,
    createdAt: new Date('2026-12-01T00:00:00Z').toISOString(),
    authorName: 'Ada',
    moderationState: 'published',
    attachments,
  }) as unknown as Post

const saved = vi.fn()

function section(p: Post) {
  return (
    <IntlProvider locale="en">
      <PostContentSection post={p} isEditing canAttachFiles onEditSave={saved} />
    </IntlProvider>
  )
}

afterEach(() => {
  cleanup()
  saved.mockReset()
})

describe('editing a post on the portal', () => {
  it('sends no files when only the title changed', async () => {
    render(section(post([file('file_a', 'a.txt')])))
    await screen.findByText('a.txt')
    fireEvent.change(screen.getByRole('textbox', { name: 'Post title' }), {
      target: { value: 'Crash on launch' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    expect(saved).toHaveBeenCalledTimes(1)
    expect(saved.mock.calls[0]![0]).toMatchObject({ title: 'Crash on launch' })
    expect(saved.mock.calls[0]![0].attachments).toBeUndefined()
  })

  it('opens on the files the post has now, and sends the rest when one is removed', async () => {
    const { rerender } = render(section(post([file('file_a', 'a.txt')])))
    await screen.findByText('a.txt')

    rerender(section(post([file('file_a', 'a.txt'), file('file_b', 'b.txt')])))
    expect(await screen.findByText('b.txt')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Remove a.txt' }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled())
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    expect(saved).toHaveBeenCalledTimes(1)
    expect(saved.mock.calls[0]![0]).toMatchObject({ attachments: [{ fileId: 'file_b' }] })
  })
})
