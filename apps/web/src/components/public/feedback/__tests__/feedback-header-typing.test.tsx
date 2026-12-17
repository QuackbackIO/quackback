// @vitest-environment happy-dom
/**
 * Writing a new post's details is the editor's work alone: a keystroke must
 * not re-render the feedback header around the editor. The post still carries
 * exactly what was typed, and a cancelled draft is gone the next time the
 * composer opens. The editor is a stub that counts its renders (it is not
 * memoized, so it renders whenever its host does) and hands the test its
 * change callbacks.
 *
 * The title is typed into its own field: a keystroke there renders the field
 * and the similar-posts search, which still sees every character, and not the
 * header around them.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ReactNode } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { IntlProvider } from 'react-intl'
import { renderToString } from 'react-dom/server'

type Doc = { json(): unknown; html(): string; markdown(): string }

const { createPost, editor, similar, boardPicker } = vi.hoisted(() => ({
  createPost: vi.fn(),
  editor: {
    renders: 0,
    onChange: null as ((json: unknown, html: string, markdown: string) => void) | null,
    onDocumentChange: null as ((document: Doc) => void) | null,
  },
  // What the similar-posts search was asked, and what its card was told.
  similar: {
    searches: [] as { title: string; enabled?: boolean }[],
    shown: [] as boolean[],
  },
  boardPicker: { renders: 0 },
}))

vi.mock('@tanstack/react-router', () => ({
  useRouter: () => ({ invalidate: vi.fn(), navigate: vi.fn() }),
  useRouteContext: (opts?: { select?: (context: never) => unknown }) => {
    const context = {
      session: { user: { name: 'Ada Example', email: 'ada@example.com', principalType: 'user' } },
    }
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
  const proxy = new Proxy(
    {},
    { get: (_target, prop) => (typeof prop === 'string' ? make(prop) : undefined) }
  )
  return {
    AnimatePresence: ({ children }: { children?: ReactNode }) => children,
    motion: proxy,
    m: proxy,
  }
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

import { createPublicPostSchema } from '@/lib/shared/schemas/posts'
import { FeedbackHeaderAnimated } from '../feedback-header-animated'

const BOARD = { id: 'board_1', name: 'Ideas', slug: 'ideas' }

function renderHeader(draft?: { title: string; key: number }) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <IntlProvider locale="en" messages={{}} onError={() => {}}>
        <FeedbackHeaderAnimated
          workspaceName="Acme"
          boards={[BOARD]}
          defaultBoardId={BOARD.id}
          boardPermissions={{ [BOARD.id]: { canSubmit: true, canVote: true } }}
          draft={draft}
        />
      </IntlProvider>
    </QueryClientProvider>
  )
}

function typeTitle(value: string) {
  fireEvent.change(screen.getByRole('textbox', { name: 'Feedback title' }), {
    target: { value },
  })
}

function paragraph(text: string) {
  return { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] }
}

/** Feed the editor's change callback one character at a time. */
function typeDetails(text: string) {
  for (let i = 1; i <= text.length; i++) {
    const typed = text.slice(0, i)
    const json = paragraph(typed)
    const html = `<p>${typed}</p>`
    act(() => {
      if (editor.onDocumentChange) {
        editor.onDocumentChange({ json: () => json, html: () => html, markdown: () => typed })
      } else {
        editor.onChange!(json, html, typed)
      }
    })
  }
}

beforeEach(() => {
  createPost.mockReset()
  createPost.mockResolvedValue({ id: 'post_1', board: { slug: 'ideas' } })
})

afterEach(() => {
  cleanup()
  editor.renders = 0
  editor.onChange = null
  editor.onDocumentChange = null
  similar.searches = []
  similar.shown = []
  boardPicker.renders = 0
})

/** Type into the title one character at a time, as a person does. */
function typeTitleByKey(text: string, from = '') {
  for (let i = 1; i <= text.length; i++) typeTitle(from + text.slice(0, i))
}

describe('feedback header title', () => {
  it('opens with a handed-in draft title, ready to finish', async () => {
    // happy-dom has no scrollIntoView; the composer scrolls itself into view.
    const scrollIntoView = Element.prototype.scrollIntoView
    Element.prototype.scrollIntoView = vi.fn()
    try {
      renderHeader({ title: 'zapier', key: 1 })
      await screen.findByTestId('editor')
      const field = screen.getByRole<HTMLInputElement>('textbox', { name: 'Feedback title' })
      expect(field.value).toBe('zapier')
      expect(document.activeElement).toBe(field)
      expect(Element.prototype.scrollIntoView).toHaveBeenCalled()
    } finally {
      Element.prototype.scrollIntoView = scrollIntoView
    }
  })

  it('cuts a long draft to the title limit, so it can be submitted', async () => {
    const scrollIntoView = Element.prototype.scrollIntoView
    Element.prototype.scrollIntoView = vi.fn()
    try {
      renderHeader({ title: 'x'.repeat(250), key: 1 })
      await screen.findByTestId('editor')
      const field = screen.getByRole<HTMLInputElement>('textbox', { name: 'Feedback title' })
      expect(field.value).toHaveLength(200)
    } finally {
      Element.prototype.scrollIntoView = scrollIntoView
    }
  })

  it('does not re-render the header per keystroke in the title', async () => {
    renderHeader()
    typeTitle('D')
    await screen.findByTestId('editor')

    editor.renders = 0
    boardPicker.renders = 0
    typeTitleByKey('ark mode', 'D')

    expect(editor.renders).toBe(0)
    expect(boardPicker.renders).toBe(0)
    expect(screen.getByRole<HTMLInputElement>('textbox', { name: 'Feedback title' }).value).toBe(
      'Dark mode'
    )
  })

  it('hands the similar-posts search every keystroke of the title', async () => {
    renderHeader()
    typeTitle('D')
    await screen.findByTestId('editor')
    typeTitleByKey('ark mode', 'D')

    const titles = similar.searches.map((search) => search.title)
    for (const typed of ['Da', 'Dar', 'Dark', 'Dark ', 'Dark m', 'Dark mode']) {
      expect(titles).toContain(typed)
    }
    expect(similar.searches.at(-1)).toEqual({ title: 'Dark mode', enabled: true })
    // The card shows once the title is five characters long.
    expect(similar.shown.at(-1)).toBe(true)
    typeTitle('Dark')
    expect(similar.shown.at(-1)).toBe(false)
  })

  it('posts the title as typed and clears it after a cancel', async () => {
    renderHeader()
    typeTitle('D')
    await screen.findByTestId('editor')
    typeTitleByKey('ark mode', 'D')

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    const title = screen.getByRole<HTMLInputElement>('textbox', { name: 'Feedback title' })
    expect(title.value).toBe('')

    typeTitleByKey('Light mode')
    await screen.findByTestId('editor')
    fireEvent.click(screen.getByRole('button', { name: 'Post' }))

    await waitFor(() => expect(createPost).toHaveBeenCalledTimes(1))
    expect(createPost.mock.calls[0]![0]).toMatchObject({ title: 'Light mode' })
  })

  it('asks for a title before posting', async () => {
    renderHeader()
    typeTitle('D')
    await screen.findByTestId('editor')
    typeTitle('   ')

    fireEvent.click(screen.getByRole('button', { name: 'Post' }))

    expect(await screen.findByText('Please add a title')).toBeTruthy()
    expect(createPost).not.toHaveBeenCalled()
  })
})

describe('feedback header post composer', () => {
  it('does not re-render the header per keystroke in the details', async () => {
    renderHeader()
    typeTitle('Dark mode')
    await screen.findByTestId('editor')

    editor.renders = 0
    typeDetails('Please add it')
    expect(editor.renders).toBe(0)
  })

  it('posts the details as typed', async () => {
    renderHeader()
    typeTitle('Dark mode')
    await screen.findByTestId('editor')
    typeDetails('Please add it')

    fireEvent.click(screen.getByRole('button', { name: 'Post' }))

    await waitFor(() => expect(createPost).toHaveBeenCalledTimes(1))
    expect(createPost.mock.calls[0]![0]).toEqual({
      attemptId: expect.stringMatching(/^[a-f0-9-]{36}$/),
      boardId: BOARD.id,
      title: 'Dark mode',
      content: 'Please add it',
      contentJson: paragraph('Please add it'),
    })
  })

  it('retries a failed draft but gives a second identical submission a fresh attempt', async () => {
    renderHeader()
    createPost.mockRejectedValueOnce(new Error('offline'))
    typeTitle('Dark mode')
    const post = () => fireEvent.click(screen.getByRole('button', { name: 'Post' }))
    post()
    await screen.findByText('Could not submit your feedback. Please try again.')
    post()
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Post' })).toBeNull())
    typeTitle('Dark mode')
    post()
    await waitFor(() => expect(createPost).toHaveBeenCalledTimes(3))
    const [first, retry, another] = createPost.mock.calls.map(([payload]) => payload.attemptId)
    expect(first).toBeTruthy()
    expect(retry).toBe(first)
    expect(another).not.toBe(first)
  })

  it('starts over after a cancel', async () => {
    renderHeader()
    typeTitle('Dark mode')
    await screen.findByTestId('editor')
    typeDetails('Please add it')
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))

    typeTitle('Light mode')
    await screen.findByTestId('editor')
    fireEvent.click(screen.getByRole('button', { name: 'Post' }))

    await waitFor(() => expect(createPost).toHaveBeenCalledTimes(1))
    expect(createPost.mock.calls[0]![0]).toStrictEqual({
      attemptId: expect.stringMatching(/^[a-f0-9-]{36}$/),
      boardId: BOARD.id,
      title: 'Light mode',
      content: '',
    })
  })

  it('posts a title on its own, before the details editor mounts, as a payload the server accepts', async () => {
    renderHeader()
    typeTitle('Dark mode')
    fireEvent.click(screen.getByRole('button', { name: 'Post' }))

    await waitFor(() => expect(createPost).toHaveBeenCalledTimes(1))
    const payload = createPost.mock.calls[0]![0]
    expect(payload).toStrictEqual({
      attemptId: expect.stringMatching(/^[a-f0-9-]{36}$/),
      boardId: BOARD.id,
      title: 'Dark mode',
      content: '',
    })
    expect(createPublicPostSchema.safeParse(payload).success).toBe(true)
  })

  // The server refuses a longer title, and retrying cannot fix that.
  it('caps the title at the length the server accepts', () => {
    renderHeader()
    expect(screen.getByLabelText('Feedback title')).toHaveAttribute('maxLength', '200')
    const post = { boardId: BOARD.id, title: '', content: '' }
    expect(createPublicPostSchema.safeParse({ ...post, title: 'x'.repeat(200) }).success).toBe(true)
    expect(createPublicPostSchema.safeParse({ ...post, title: 'x'.repeat(201) }).success).toBe(
      false
    )
  })

  it('says the details are too long instead of sending them', async () => {
    renderHeader()
    typeTitle('Dark mode')
    await screen.findByTestId('editor')
    const long = 'x'.repeat(10_001)
    act(() => {
      editor.onDocumentChange!({
        json: () => paragraph(long),
        html: () => long,
        markdown: () => long,
      })
    })
    fireEvent.click(screen.getByRole('button', { name: 'Post' }))

    expect(await screen.findByText('Keep the details under 10,000 characters.')).toBeTruthy()
    expect(createPost).not.toHaveBeenCalled()
  })

  it('shows a short message, never the server error, when the post fails', async () => {
    const serverError =
      '[{"expected":"object","code":"invalid_type","path":["contentJson"],"message":"Invalid input: expected object, received null"}]'
    createPost.mockRejectedValue(new Error(serverError))
    renderHeader()
    typeTitle('Dark mode')
    await screen.findByTestId('editor')
    fireEvent.click(screen.getByRole('button', { name: 'Post' }))

    expect(
      await screen.findByText('Could not submit your feedback. Please try again.')
    ).toBeTruthy()
    expect(screen.queryByText(/invalid_type|expected object/)).toBeNull()
  })

  it('says how long to wait when the address has posted too many this hour', async () => {
    // In the browser a typed refusal is a plain Error carrying code and retryAfter.
    createPost.mockRejectedValue(
      Object.assign(new Error('Too many posts, please try again later'), {
        code: 'RATE_LIMITED',
        statusCode: 429,
        retryAfter: 1150,
      })
    )
    renderHeader()
    typeTitle('Dark mode')
    await screen.findByTestId('editor')
    fireEvent.click(screen.getByRole('button', { name: 'Post' }))

    expect(
      await screen.findByText('Too many posts from here in the last hour. Try again in 20 minutes.')
    ).toBeTruthy()
    expect(screen.queryByText('Could not submit your feedback. Please try again.')).toBeNull()
  })
})

describe('opening the composer', () => {
  it('opens when the title field was focused before hydration', async () => {
    const tree = (
      <QueryClientProvider client={new QueryClient()}>
        <IntlProvider locale="en" messages={{}} onError={() => {}}>
          <FeedbackHeaderAnimated
            workspaceName="Acme"
            boards={[BOARD]}
            defaultBoardId={BOARD.id}
            boardPermissions={{ [BOARD.id]: { canSubmit: true, canVote: true } }}
          />
        </IntlProvider>
      </QueryClientProvider>
    )
    const container = document.createElement('div')
    container.innerHTML = renderToString(tree)
    document.body.appendChild(container)
    // A visitor's click on the server-rendered field, before React runs.
    container.querySelector<HTMLInputElement>('input[aria-label="Feedback title"]')!.focus()

    render(tree, { container, hydrate: true })

    expect(await screen.findByTestId('editor')).toBeTruthy()
  })
})
