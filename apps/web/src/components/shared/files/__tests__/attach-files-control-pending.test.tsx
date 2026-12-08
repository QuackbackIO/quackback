// @vitest-environment happy-dom
/**
 * A file picked before the tray's chunk has loaded is not lost: the submit is
 * held from the pick, not from when the tray mounts, and the paperclip starts
 * fetching the tray as soon as it is pointed at. The chunk is deliberately not
 * imported ahead here, so that window exists.
 */
import { describe, it, expect, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { IntlProvider } from 'react-intl'
import type { UploadedFile } from '@/lib/shared/conversation/types'

vi.mock('@/components/shared/files/file-viewer-context', () => ({
  useFileViewer: () => ({ open: vi.fn() }),
}))
const uploads = vi.hoisted(() => ({ resolve: [] as Array<(f: UploadedFile) => void> }))
vi.mock('@/lib/client/hooks/use-file-upload', () => {
  const upload = (file: File) =>
    new Promise<UploadedFile>((resolve) =>
      uploads.resolve.push(() =>
        resolve({
          fileId: 'file_1',
          url: `/f/${file.name}`,
          name: file.name,
          contentType: 'text/plain',
          size: file.size,
          family: 'text',
        })
      )
    )
  return { useAgentFileUpload: () => ({ upload }), usePortalFileUpload: () => ({ upload }) }
})

const { useAttachFiles, AttachFilesButton, AttachFilesField, LazyPortalOwnerAttachmentsField } =
  await import('../attach-files-control')

let latest: ReturnType<typeof useAttachFiles>
function Composer() {
  const control = useAttachFiles()
  latest = control
  return (
    <IntlProvider locale="en">
      <AttachFilesButton control={control} />
      <AttachFilesField control={control} Field={LazyPortalOwnerAttachmentsField} />
      <button type="submit" disabled={control.holdSubmit}>
        Send
      </button>
    </IntlProvider>
  )
}

describe('a file picked before the tray loads', () => {
  it('holds the submit from the pick until the file is uploaded', async () => {
    render(<Composer />)
    const input = screen.getByTestId('attach-files-input') as HTMLInputElement
    Object.defineProperty(input, 'files', {
      value: [new File(['x'], 'log.txt', { type: 'text/plain' })],
      configurable: true,
    })
    fireEvent.change(input)

    // The tray has not loaded yet: nothing has reported, and the submit waits.
    expect(latest.state).toBeNull()
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled()

    await screen.findByText('log.txt', undefined, { timeout: 30_000 })
    await waitFor(() => expect(uploads.resolve).toHaveLength(1))
    await act(async () => uploads.resolve[0]!({} as UploadedFile))
    await waitFor(() => expect(latest.attachments).toEqual([{ fileId: 'file_1' }]))
    expect(screen.getByRole('button', { name: 'Send' })).toBeEnabled()
  })
})
