// @vitest-environment happy-dom
/**
 * A signed-in person attaches files to a new post: the paperclip is theirs
 * alone (an anonymous visitor sees none), the post is sent with the files by
 * id, and a refused file is worded under the files.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ReactNode } from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { IntlProvider } from 'react-intl'

const { createPost, editor, similar, boardPicker, viewer } = vi.hoisted(() => ({
  createPost: vi.fn(),
  editor: { renders: 0, onChange: null as unknown, onDocumentChange: null as unknown },
  similar: { searches: [] as unknown[], shown: [] as boolean[] },
  boardPicker: { renders: 0 },
  viewer: { session: null as unknown },
}))

vi.mock('@tanstack/react-router', () => ({
  useRouter: () => ({ invalidate: vi.fn(), navigate: vi.fn() }),
  useRouteContext: (opts?: { select?: (context: never) => unknown }) => {
    const context = { session: viewer.session }
    return opts?.select ? opts.select(context as never) : context
  },
}))
vi.mock('@/lib/client/hooks/use-image-upload', () => ({
  usePortalMediaUpload: () => ({ upload: vi.fn() }),
}))
vi.mock('@/lib/client/mutations/portal-posts', () => ({
  useCreatePublicPost: () => ({ mutateAsync: createPost, isPending: false }),
}))
vi.mock('@/components/auth/auth-popover-context', () => ({
  useAuthPopover: () => ({ openAuthPopover: vi.fn() }),
}))
vi.mock('@/lib/client/hooks/use-auth-broadcast', () => ({ useAuthBroadcast: () => {} }))
vi.mock('@/lib/client/hooks/use-similar-posts', () => ({
  useSimilarPosts: (options: { title: string; enabled?: boolean }) => {
    similar.searches.push({ title: options.title, enabled: options.enabled })
    return { posts: [] }
  },
}))
vi.mock('@/lib/client/hooks/use-ensure-anon-session', () => ({
  useEnsureAnonSession: () => async () => true,
}))
vi.mock('@/lib/client/auth-client', () => ({ signOut: vi.fn() }))
vi.mock('@/lib/client/queries/portal', () => ({ removeViewerScopedPortalQueries: vi.fn() }))
vi.mock('@/components/public/similar-posts-card', () => ({
  SimilarPostsCard: ({ show }: { show: boolean }) => {
    similar.shown.push(show)
    return null
  },
}))
vi.mock('@/components/public/feedback/posting-to-board', () => ({
  PostingToBoard: () => {
    boardPicker.renders++
    return null
  },
}))
vi.mock('framer-motion', async () => {
  const { createElement, forwardRef } = await import('react')
  const MOTION_PROPS = new Set(['initial', 'animate', 'exit', 'transition', 'variants', 'layout'])
  const make = (tag: string) =>
    forwardRef<HTMLElement, Record<string, unknown>>((props, ref) => {
      const { children, ...rest } = props
      const dom: Record<string, unknown> = { ref }
      for (const [key, value] of Object.entries(rest)) {
        if (!MOTION_PROPS.has(key)) dom[key] = value
      }
      return createElement(tag, dom, children as ReactNode)
    })
  // One component per tag, so a re-render keeps what is mounted (the file
  // tray reports on mount, and a fresh tag type would remount it each time).
  const made = new Map<string, ReturnType<typeof make>>()
  const proxy = new Proxy(
    {},
    {
      get: (_target, prop) => {
        if (typeof prop !== 'string') return undefined
        if (!made.has(prop)) made.set(prop, make(prop))
        return made.get(prop)
      },
    }
  )
  return {
    AnimatePresence: ({ children }: { children?: ReactNode }) => children,
    motion: proxy,
    m: proxy,
  }
})
vi.mock('@/components/shared/files/file-viewer-context', () => ({
  useFileViewer: () => ({ open: vi.fn() }),
}))
vi.mock('@/lib/client/hooks/use-file-upload', () => {
  const upload = async (file: File) => ({
    fileId: 'file_log',
    url: `/api/storage/files/${file.name}`,
    name: file.name,
    contentType: 'text/plain',
    size: file.size,
    family: 'text' as const,
  })
  return { useAgentFileUpload: () => ({ upload }), usePortalFileUpload: () => ({ upload }) }
})
vi.mock('@/components/ui/rich-text-editor', () => ({
  RichTextEditor: (props: {
    onChange?: typeof editor.onChange
    onDocumentChange?: typeof editor.onDocumentChange
  }) => {
    editor.renders++
    editor.onChange = props.onChange ?? null
    editor.onDocumentChange = props.onDocumentChange ?? null
    return <div data-testid="editor" />
  },
}))

import { FeedbackHeaderAnimated } from '../feedback-header-animated'
import { AttachmentRefusalError } from '@/lib/shared/files/attachment-refusal'

await import('@/components/shared/files/owner-attachments-field')

const BOARD = { id: 'board_1', name: 'Ideas', slug: 'ideas' }

afterEach(() => {
  cleanup()
  viewer.session = null
  createPost.mockReset()
})

async function openComposer(principalType: string) {
  viewer.session = {
    user: { name: 'Ada Example', email: 'ada@example.com', principalType },
  }
  render(
    <QueryClientProvider client={new QueryClient()}>
      <IntlProvider locale="en" messages={{}} onError={() => {}}>
        <FeedbackHeaderAnimated
          workspaceName="Acme"
          boards={[BOARD]}
          defaultBoardId={BOARD.id}
          user={null}
          boardPermissions={{ [BOARD.id]: { canSubmit: true, canVote: true } }}
        />
      </IntlProvider>
    </QueryClientProvider>
  )
  fireEvent.change(screen.getByRole('textbox', { name: 'Feedback title' }), {
    target: { value: 'Dark mode' },
  })
  await screen.findByTestId('editor')
}

async function pickFile(name: string) {
  const input = screen.getByTestId('attach-files-input') as HTMLInputElement
  Object.defineProperty(input, 'files', {
    value: [new File(['x'], name, { type: 'text/plain' })],
    configurable: true,
  })
  fireEvent.change(input)
  await screen.findByText(name)
  await waitFor(() =>
    expect((screen.getByRole('button', { name: 'Post' }) as HTMLButtonElement).disabled).toBe(false)
  )
}

describe('attaching files to a new post', () => {
  it('shows no paperclip to an anonymous visitor', async () => {
    await openComposer('anonymous')
    expect(screen.queryByRole('button', { name: 'Attach files' })).toBeNull()
  })

  it('sends the post with the picked file, by id', async () => {
    createPost.mockResolvedValueOnce({ id: 'post_1', board: BOARD })
    await openComposer('user')
    await pickFile('log.txt')

    fireEvent.click(screen.getByRole('button', { name: 'Post' }))

    await waitFor(() =>
      expect(createPost).toHaveBeenCalledWith(
        expect.objectContaining({ title: 'Dark mode', attachments: [{ fileId: 'file_log' }] })
      )
    )
  })

  it('words a refused file under the files, not as the form error', async () => {
    createPost.mockRejectedValueOnce(
      new AttachmentRefusalError({ ok: false, code: 'TOO_MANY_ATTACHMENTS', message: 'Too many' })
    )
    await openComposer('user')
    await pickFile('log.txt')

    fireEvent.click(screen.getByRole('button', { name: 'Post' }))

    expect(await screen.findByText('You can attach up to 10 files')).toBeTruthy()
    expect(screen.queryByText('Could not submit your feedback. Please try again.')).toBeNull()
  })
})
