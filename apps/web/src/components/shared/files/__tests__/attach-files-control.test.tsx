// @vitest-environment happy-dom
/**
 * A post or comment composer's files: the paperclip opens a picker, the tray
 * loads only once a file is picked (or an edit has files), each ready file is
 * reported by id, an upload holds the submit, an edit sends its whole set, and
 * the server's refusal is worded under the files.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { Profiler } from 'react'
import { IntlProvider } from 'react-intl'
import type { UploadedFile } from '@/lib/shared/conversation/types'

vi.mock('@/components/shared/files/use-file-viewer', () => ({
  useFileViewer: () => ({ open: vi.fn() }),
}))

const uploads = vi.hoisted(() => ({
  pending: [] as Array<{
    file: File
    resolve: (f: UploadedFile) => void
    reject: (err: Error) => void
  }>,
}))
vi.mock('@/lib/client/hooks/use-file-upload', () => {
  const upload = (file: File) =>
    new Promise<UploadedFile>((resolve, reject) => uploads.pending.push({ file, resolve, reject }))
  return {
    useAgentFileUpload: () => ({ upload }),
    usePortalFileUpload: () => ({ upload }),
  }
})

const {
  lazyTray,
  useAttachFiles,
  AttachFilesButton,
  AttachFilesField,
  LazyPortalOwnerAttachmentsField,
} = await import('../attach-files-control')
type Control = ReturnType<typeof useAttachFiles>

const uploaded = (file: File, fileId: string): UploadedFile => ({
  fileId,
  url: `/api/storage/files/${file.name}`,
  name: file.name,
  contentType: file.type || 'text/plain',
  size: file.size,
  family: 'text',
})

let latest: Control
function Composer({
  initial,
  Field = LazyPortalOwnerAttachmentsField,
}: {
  initial?: Parameters<typeof useAttachFiles>[0]
  Field?: typeof LazyPortalOwnerAttachmentsField
}) {
  const control = useAttachFiles(initial)
  latest = control
  return (
    <IntlProvider locale="en">
      <AttachFilesButton control={control} />
      <AttachFilesField control={control} Field={Field} initial={initial} />
      <button type="submit" disabled={control.holdSubmit}>
        Send
      </button>
    </IntlProvider>
  )
}

function pick(...names: string[]) {
  const input = screen.getByTestId('attach-files-input') as HTMLInputElement
  const files = names.map((name) => new File(['x'], name, { type: 'text/plain' }))
  Object.defineProperty(input, 'files', { value: files, configurable: true })
  fireEvent.change(input)
}

// The tray's chunk, loaded up front so a busy machine does not time out a
// test waiting on the import rather than on the behaviour.
await import('../owner-attachments-field')

beforeEach(() => {
  uploads.pending.length = 0
})

describe('attaching files in a post or comment composer', () => {
  it('shows a paperclip and no tray until a file is picked', () => {
    render(<Composer />)
    expect(screen.getByRole('button', { name: 'Attach files' })).toBeInTheDocument()
    expect(screen.queryByText('log.txt')).not.toBeInTheDocument()
    expect(latest.attachments).toBeUndefined()
  })

  it('uploads a picked file, holds the submit while it uploads, then reports it by id', async () => {
    render(<Composer />)
    pick('log.txt')

    expect(await screen.findByText('log.txt')).toBeInTheDocument()
    await waitFor(() => expect(uploads.pending).toHaveLength(1))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled())

    await act(async () => uploads.pending[0]!.resolve(uploaded(uploads.pending[0]!.file, 'file_1')))

    await waitFor(() => expect(latest.attachments).toEqual([{ fileId: 'file_1' }]))
    expect(screen.getByRole('button', { name: 'Send' })).toBeEnabled()
  })

  it('retries on the first pick after an edit could not load its existing files', async () => {
    const load = vi
      .fn(() => import('../owner-attachments-field'))
      .mockRejectedValueOnce(new Error('offline'))
      .mockRejectedValueOnce(new Error('still offline'))
    const Field = lazyTray(load, 'PortalOwnerAttachmentsField')
    const initial = [
      { fileId: 'file_a', url: '/a', name: 'a.txt', contentType: 'text/plain', size: 1 },
    ]
    const view = render(<Composer initial={initial} Field={Field} />)

    await waitFor(() => expect(load).toHaveBeenCalledTimes(2), { timeout: 5_000 })
    expect(screen.queryByRole('alert')).toBeNull()
    expect(latest.holdSubmit).toBe(false)
    expect(latest.attachments).toBeUndefined()

    pick('b.txt')
    expect(latest.holdSubmit).toBe(true)
    await waitFor(() => expect(uploads.pending).toHaveLength(1))
    const upload = uploads.pending[0]!
    await act(async () => upload.resolve(uploaded(upload.file, 'file_b')))
    await waitFor(() =>
      expect(latest.attachments).toEqual([{ fileId: 'file_a' }, { fileId: 'file_b' }])
    )
    expect(latest.holdSubmit).toBe(false)

    // Once the download works a new composer reuses just the component.
    view.unmount()
    render(<Composer initial={initial} Field={Field} />)
    expect(await screen.findByText('a.txt')).toBeInTheDocument()
    expect(screen.queryByText('b.txt')).toBeNull()
    expect(load).toHaveBeenCalledTimes(3)
  })

  it('opens an edit with its files and sends the whole set, without a removed one', async () => {
    const initial = [
      { fileId: 'file_a', url: '/a', name: 'a.txt', contentType: 'text/plain', size: 1 },
      { fileId: 'file_b', url: '/b', name: 'b.txt', contentType: 'text/plain', size: 1 },
    ]
    render(<Composer initial={initial} />)

    expect(await screen.findByText('a.txt')).toBeInTheDocument()
    await waitFor(() =>
      expect(latest.state).toMatchObject({
        attachments: [{ fileId: 'file_a' }, { fileId: 'file_b' }],
        changed: false,
      })
    )

    fireEvent.click(screen.getByRole('button', { name: 'Remove b.txt' }))
    await waitFor(() =>
      expect(latest.state).toMatchObject({ attachments: [{ fileId: 'file_a' }], changed: true })
    )
    expect(latest.attachments).toEqual([{ fileId: 'file_a' }])
  })

  it('sends nothing for an edit whose files did not change, so they are left alone', async () => {
    const initial = [
      { fileId: 'file_a', url: '/a', name: 'a.txt', contentType: 'text/plain', size: 1 },
    ]
    render(<Composer initial={initial} />)
    await screen.findByText('a.txt')
    await waitFor(() => expect(latest.state).toMatchObject({ changed: false }))
    expect(latest.attachments).toBeUndefined()
  })

  it('never offers to remove files while an edit opens or refreshes', async () => {
    const a = { fileId: 'file_a', url: '/a', name: 'a.txt', contentType: 'text/plain', size: 1 }
    const b = { fileId: 'file_b', url: '/b', name: 'b.txt', contentType: 'text/plain', size: 1 }
    // Inspect each committed render. The final state alone misses a brief empty replacement.
    const replacements: Control['attachments'][] = []
    const edit = (files: (typeof a)[]) => (
      <Profiler
        id="edit"
        onRender={() => {
          if (!latest.holdSubmit && latest.attachments !== undefined) {
            replacements.push(latest.attachments)
          }
        }}
      >
        <Composer initial={files} />
      </Profiler>
    )
    const view = render(edit([a]))
    await screen.findByText('a.txt')
    await waitFor(() => expect(latest.state?.changed).toBe(false))
    expect.soft(replacements).toEqual([])

    replacements.length = 0
    view.rerender(edit([b]))
    await screen.findByText('b.txt')
    await waitFor(() => expect(latest.state?.attachments).toEqual([{ fileId: 'file_b' }]))
    expect(replacements).toEqual([])

    fireEvent.click(screen.getByRole('button', { name: 'Remove b.txt' }))
    await waitFor(() => expect(latest.attachments).toEqual([]))
    expect(replacements).toContainEqual([])
  })

  it('opens on the files the post has now when they change on the server, unless edited', async () => {
    const a = { fileId: 'file_a', url: '/a', name: 'a.txt', contentType: 'text/plain', size: 1 }
    const c = { fileId: 'file_c', url: '/c', name: 'c.txt', contentType: 'text/plain', size: 1 }
    const { rerender } = render(<Composer initial={[a]} />)
    await screen.findByText('a.txt')

    rerender(<Composer initial={[a, c]} />)
    expect(await screen.findByText('c.txt')).toBeInTheDocument()
    await waitFor(() => expect(latest.state).toMatchObject({ changed: false }))
    expect(latest.attachments).toBeUndefined()
  })

  it('holds the submit while a file failed to upload, and says why', async () => {
    render(<Composer />)
    pick('log.txt')
    await waitFor(() => expect(uploads.pending).toHaveLength(1))
    await act(async () => uploads.pending[0]!.reject(new Error('Network down')))

    expect(
      await screen.findByText("Retry or remove the files that didn't upload.")
    ).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled()
  })

  it("words the server's refusal under the files, and a new pick clears it", async () => {
    render(<Composer />)
    pick('log.txt')
    await screen.findByText('log.txt')

    act(() => latest.setRefusal('FILE_EXPIRED'))
    expect(
      await screen.findByText('A file is no longer available. Attach it again.')
    ).toBeInTheDocument()
    act(() => latest.setRefusal('TOO_MANY_ATTACHMENTS'))
    expect(await screen.findByText('You can attach up to 10 files')).toBeInTheDocument()
    act(() => latest.setRefusal('ATTACHMENTS_SIGN_IN'))
    expect(await screen.findByText('Sign in to attach files.')).toBeInTheDocument()
    act(() => latest.setRefusal('ATTACHMENT_INVALID'))
    expect(
      await screen.findByText("A file can't be attached. Remove it and try again.")
    ).toBeInTheDocument()

    pick('other.txt')
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument())
  })

  it('a reset after a submit empties the tray', async () => {
    render(<Composer />)
    pick('log.txt')
    await screen.findByText('log.txt')

    act(() => latest.reset())
    await waitFor(() => expect(screen.queryByText('log.txt')).not.toBeInTheDocument())
    expect(latest.attachments).toBeUndefined()
  })
})
