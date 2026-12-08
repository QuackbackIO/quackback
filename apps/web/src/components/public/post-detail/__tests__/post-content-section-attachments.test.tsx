// @vitest-environment happy-dom
/**
 * The portal post page lists the post's files under its words, draws them
 * from their stable links, and asks the server for fresh links only when the
 * viewer opens. A post with no files shows nothing more than it did.
 */
import '@testing-library/jest-dom/vitest'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { IntlProvider } from 'react-intl'
import { FileViewerContext } from '@/components/shared/files/file-viewer-context'
import type { ViewerFile } from '@/components/shared/files/types'

const links = vi.hoisted(() => vi.fn())
vi.mock('@/lib/server/functions/post-attachments', () => ({
  getPostAttachmentLinksFn: (...args: unknown[]) => links(...args),
}))
vi.mock('../similar-posts-section', () => ({ SimilarPostsSection: () => null }))
vi.mock('../post-actions-menu', () => ({ PostActionsMenu: () => null }))
vi.mock('@/components/public/post-content', () => ({ PostContent: () => null }))

const { PostContentSection } = await import('../post-content-section')

type Post = Parameters<typeof PostContentSection>[0]['post']

const STABLE = '/api/files/post/post_1/file_txt'
const basePost = {
  id: 'post_1',
  title: 'Crash on start',
  content: 'Diagnostics attached.',
  contentJson: null,
  createdAt: new Date('2026-12-01T00:00:00Z').toISOString(),
  authorName: 'Ada',
  moderationState: 'published',
} as unknown as Post

const withFiles = {
  ...basePost,
  attachments: [
    {
      fileId: 'file_txt',
      url: STABLE,
      name: 'diagnostics.txt',
      contentType: 'text/plain',
      size: 23,
      family: 'text',
    },
    {
      fileId: 'file_png',
      url: '/api/files/post/post_1/file_png',
      name: 'screen.png',
      contentType: 'image/png',
      size: 2048,
      family: 'image',
      preview: { thumbUrl: '/api/files/post/post_1/file_png?v=thumb' },
    },
  ],
} as unknown as Post

const opened = vi.fn<(files: ViewerFile[], index: number) => void>()

function renderSection(post: Post) {
  return render(
    <IntlProvider locale="en">
      <FileViewerContext.Provider value={{ open: opened }}>
        <PostContentSection post={post} />
      </FileViewerContext.Provider>
    </IntlProvider>
  )
}

afterEach(() => {
  cleanup()
  links.mockReset()
  opened.mockReset()
})

describe('post attachments on the portal post page', () => {
  it('lists the post files, drawn from their stable links', async () => {
    const { container } = renderSection(withFiles)
    // The cards load with the first post that has files.
    await screen.findByText('diagnostics.txt')
    expect(screen.getByText('diagnostics.txt')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Open screen.png' })).toBeInTheDocument()
    expect(container.querySelector('img')).toHaveAttribute(
      'src',
      '/api/files/post/post_1/file_png?v=thumb'
    )
    // Nothing is fetched to draw the list.
    expect(links).not.toHaveBeenCalled()
  })

  it('shows nothing for a post without files', () => {
    for (const post of [basePost, { ...basePost, attachments: [] } as Post]) {
      const { container } = renderSection(post)
      expect(container.querySelector('[data-post-attachments]')).toBeNull()
      expect(container.querySelector('img')).toBeNull()
      cleanup()
    }
    expect(links).not.toHaveBeenCalled()
  })

  it('opens the viewer on links fetched at that moment', async () => {
    links.mockResolvedValue({
      ok: true,
      attachments: [
        { fileId: 'file_txt', url: '/api/storage/attachments/a.txt?read=fresh&exp=1' },
        {
          fileId: 'file_png',
          url: '/api/storage/attachments/b.png?read=fresh&exp=1',
          preview: { thumbUrl: '/api/storage/attachments/b.png.thumb?read=fresh&exp=1' },
        },
      ],
    })
    renderSection(withFiles)
    await screen.findByText('diagnostics.txt')
    fireEvent.click(screen.getByRole('button', { name: 'Open screen.png' }))

    await waitFor(() => expect(opened).toHaveBeenCalledTimes(1))
    expect(links).toHaveBeenCalledWith({ data: { postId: 'post_1' } })
    const [files, index] = opened.mock.calls[0]!
    expect(files.map((f) => f.name)).toEqual(['diagnostics.txt', 'screen.png'])
    expect(files[index]!.name).toBe('screen.png')
    expect(files.map((f) => f.url)).toEqual([
      '/api/storage/attachments/a.txt?read=fresh&exp=1',
      '/api/storage/attachments/b.png?read=fresh&exp=1',
    ])
    expect(files[1]!.preview?.thumbUrl).toBe(
      '/api/storage/attachments/b.png.thumb?read=fresh&exp=1'
    )
  })

  it('still opens the viewer, on the stable links, when fresh ones are refused or fail', async () => {
    renderSection(withFiles)
    await screen.findByText('diagnostics.txt')
    links.mockResolvedValueOnce({ ok: false, code: 'NOT_FOUND' })
    fireEvent.click(screen.getByText('diagnostics.txt'))
    await waitFor(() => expect(opened).toHaveBeenCalledTimes(1))
    expect(opened.mock.calls[0]![0].map((f) => f.url)).toEqual([
      STABLE,
      '/api/files/post/post_1/file_png',
    ])

    links.mockRejectedValueOnce(new Error('offline'))
    fireEvent.click(screen.getByText('diagnostics.txt'))
    await waitFor(() => expect(opened).toHaveBeenCalledTimes(2))
    expect(opened.mock.calls[1]![0][0]!.url).toBe(STABLE)
  })
})
