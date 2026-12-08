// @vitest-environment happy-dom
/**
 * A signed-in commenter attaches files to a comment: the paperclip shows only
 * for them (never for an anonymous visitor), the comment is sent with the
 * files by id, and the server's refusal of a file is worded under the files
 * instead of as the form's error.
 */
import { describe, it, expect, afterEach, vi } from 'vitest'
import { render, screen, cleanup, fireEvent, act, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { IntlProvider } from 'react-intl'
import type { PostId } from '@quackback/ids'
import type { UploadedFile } from '@/lib/shared/conversation/types'

type Doc = { json(): unknown; html(): string; markdown(): string }

const editor = vi.hoisted(() => ({
  onDocumentChange: null as ((document: Doc) => void) | null,
}))
const viewer = vi.hoisted(() => ({
  session: null as null | { user: { name: string; email: string; principalType: string } },
}))

vi.mock('@/components/ui/rich-text-editor', () => ({
  RichTextEditor: (props: { onDocumentChange?: (document: Doc) => void }) => {
    editor.onDocumentChange = props.onDocumentChange ?? null
    return <div data-testid="editor" />
  },
}))
vi.mock('@tanstack/react-router', () => ({
  useRouter: () => ({ invalidate: vi.fn() }),
  useRouteContext: (opts?: { select?: (context: never) => unknown }) => {
    const context = { session: viewer.session }
    return opts?.select ? opts.select(context as never) : context
  },
}))
vi.mock('@/components/shared/files/file-viewer-context', () => ({
  useFileViewer: () => ({ open: vi.fn() }),
}))
vi.mock('@/lib/client/hooks/use-file-upload', () => {
  const upload = async (file: File): Promise<UploadedFile> => ({
    fileId: 'file_log',
    url: `/api/storage/files/${file.name}`,
    name: file.name,
    contentType: 'text/plain',
    size: file.size,
    family: 'text',
  })
  return { useAgentFileUpload: () => ({ upload }), usePortalFileUpload: () => ({ upload }) }
})

import { CommentForm, type CreateCommentMutation } from '../comment-form'
import { AttachmentRefusalError } from '@/lib/shared/files/attachment-refusal'

await import('@/components/shared/files/owner-attachments-field')

afterEach(() => {
  cleanup()
  viewer.session = null
})

const POST_ID = 'post_01h00000000000000000000000' as PostId
const signedIn = (principalType: string) => ({
  user: { name: 'Riley', email: 'riley@example.com', principalType },
})

function renderForm(mutate: CreateCommentMutation['mutate'], attaching = true) {
  const createComment = { mutate, isPending: false } as unknown as CreateCommentMutation
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <IntlProvider locale="en" onError={() => {}}>
        <CommentForm
          postId={POST_ID}
          user={{ name: 'Riley', email: 'riley@example.com' }}
          createComment={createComment}
          attachFrom={attaching ? 'portal' : undefined}
        />
      </IntlProvider>
    </QueryClientProvider>
  )
}

async function type(text: string) {
  fireEvent.pointerEnter(screen.getAllByRole('textbox')[0]!)
  await screen.findByTestId('editor')
  act(() => {
    editor.onDocumentChange!({
      json: () => ({
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
      }),
      html: () => `<p>${text}</p>`,
      markdown: () => text,
    })
  })
}

function pick(name: string) {
  const input = screen.getByTestId('attach-files-input') as HTMLInputElement
  Object.defineProperty(input, 'files', {
    value: [new File(['x'], name, { type: 'text/plain' })],
    configurable: true,
  })
  fireEvent.change(input)
}

describe('attaching files to a comment', () => {
  it('shows no paperclip to an anonymous visitor, or where attaching is off', () => {
    viewer.session = signedIn('anonymous')
    renderForm(vi.fn())
    expect(screen.queryByRole('button', { name: 'Attach files' })).toBeNull()
    cleanup()

    viewer.session = signedIn('user')
    renderForm(vi.fn(), false)
    expect(screen.queryByRole('button', { name: 'Attach files' })).toBeNull()
  })

  it('sends the comment with the picked file, by id', async () => {
    viewer.session = signedIn('user')
    const mutate = vi.fn()
    const { container } = renderForm(mutate)

    pick('log.txt')
    expect(await screen.findByText('log.txt')).toBeTruthy()
    await waitFor(() => expect(screen.queryByText('Uploading log.txt')).toBeNull())
    await type('See the log')
    fireEvent.submit(container.querySelector('form')!)

    expect(mutate).toHaveBeenCalledWith(
      expect.objectContaining({ content: 'See the log', attachments: [{ fileId: 'file_log' }] }),
      expect.anything()
    )
  })

  it("words the server's refusal of a file under the files, not as the form's error", async () => {
    viewer.session = signedIn('user')
    const mutate = vi.fn((_vars: unknown, opts: { onError: (err: Error) => void }) =>
      opts.onError(
        new AttachmentRefusalError({
          ok: false,
          code: 'FILE_EXPIRED',
          message: 'This file is no longer available. Attach it again.',
        })
      )
    )
    const { container } = renderForm(mutate as unknown as CreateCommentMutation['mutate'])

    pick('log.txt')
    await screen.findByText('log.txt')
    await waitFor(() => expect(screen.queryByText('Uploading log.txt')).toBeNull())
    await type('See the log')
    fireEvent.submit(container.querySelector('form')!)

    expect(await screen.findByText('A file is no longer available. Attach it again.')).toBeTruthy()
    expect(screen.queryByText('This file is no longer available. Attach it again.')).toBeNull()
  })
})
