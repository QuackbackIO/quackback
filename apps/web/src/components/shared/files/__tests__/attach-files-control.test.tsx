// @vitest-environment happy-dom
/**
 * A post or comment composer's files: the paperclip opens a picker, the tray
 * loads only once a file is picked (or an edit has files), each ready file is
 * reported by id, an upload holds the submit, an edit sends its whole set, and
 * the server's refusal is worded under the files.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { IntlProvider } from 'react-intl'
import type { UploadedFile } from '@/lib/shared/conversation/types'

vi.mock('@/components/shared/files/file-viewer-context', () => ({
  useFileViewer: () => ({ open: vi.fn() }),
}))

const uploads = vi.hoisted(() => ({
  pending: [] as Array<{ file: File; resolve: (f: UploadedFile) => void }>,
}))
vi.mock('@/lib/client/hooks/use-file-upload', () => {
  const upload = (file: File) =>
    new Promise<UploadedFile>((resolve) => uploads.pending.push({ file, resolve }))
  return {
    useAgentFileUpload: () => ({ upload }),
    usePortalFileUpload: () => ({ upload }),
  }
})

const { useAttachFiles, AttachFilesButton, AttachFilesField, LazyPortalOwnerAttachmentsField } =
  await import('../attach-files-control')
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
function Composer({ initial }: { initial?: Parameters<typeof useAttachFiles>[0] }) {
  const control = useAttachFiles(initial)
  latest = control
  return (
    <IntlProvider locale="en">
      <AttachFilesButton control={control} />
      <AttachFilesField
        control={control}
        Field={LazyPortalOwnerAttachmentsField}
        initial={initial}
      />
      <button type="submit" disabled={control.uploading}>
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
