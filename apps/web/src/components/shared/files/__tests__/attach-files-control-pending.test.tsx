// @vitest-environment happy-dom
/**
 * A file picked before the tray's chunk has loaded is not lost: the submit is
 * held from the pick, not from when the tray mounts, and the paperclip starts
 * fetching the tray as soon as it is pointed at. The chunk is deliberately not
 * imported ahead here, so that window exists.
 */
import { beforeEach, describe, it, expect, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { IntlProvider } from 'react-intl'
import type { UploadedFile } from '@/lib/shared/conversation/types'

vi.mock('@/components/shared/files/use-file-viewer', () => ({
  useFileViewer: () => ({ open: vi.fn() }),
}))
const uploads = vi.hoisted(() => ({ resolve: [] as Array<() => void> }))
vi.mock('@/lib/client/hooks/use-file-upload', () => {
  const upload = (file: File) =>
    new Promise<UploadedFile>((resolve) =>
      uploads.resolve.push(() =>
        resolve({
          fileId: 'file_' + file.name,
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
// Polling the final button state misses a transient, clickable render.
const enabled: string[][] = []
function Composer({ showTray = true }: { showTray?: boolean }) {
  const control = useAttachFiles()
  latest = control
  return (
    <IntlProvider locale="en">
      <AttachFilesButton control={control} />
      {showTray && <AttachFilesField control={control} Field={LazyPortalOwnerAttachmentsField} />}
      <button
        type="submit"
        disabled={control.holdSubmit}
        ref={(button) => {
          if (button && !button.disabled) {
            enabled.push(control.attachments?.map((a) => a.fileId) ?? [])
          }
        }}
      >
        Send
      </button>
    </IntlProvider>
  )
}

function pick(name: string) {
  const input = screen.getByTestId('attach-files-input') as HTMLInputElement
  Object.defineProperty(input, 'files', {
    value: [new File(['x'], name, { type: 'text/plain' })],
    configurable: true,
  })
  fireEvent.change(input)
}

describe('a file picked before the tray loads', () => {
  beforeEach(() => {
    uploads.resolve.length = 0
    enabled.length = 0
  })

  it('never enables Send with an empty or stale list between picking and uploading', async () => {
    render(<Composer />)
    const send = screen.getByRole('button', { name: 'Send' })
    expect(send).toBeEnabled()
    enabled.length = 0
    pick('log.txt')

    // The tray has not loaded yet: nothing has reported, and the submit waits.
    expect(latest.state).toBeNull()
    expect(send).toBeDisabled()
    await screen.findByText('log.txt', undefined, { timeout: 30_000 })
    await waitFor(() => expect(uploads.resolve).toHaveLength(1))
    expect.soft(enabled).toEqual([])
    await act(async () => uploads.resolve[0]!())
    await waitFor(() => expect(send).toBeEnabled())
    expect(latest.attachments).toEqual([{ fileId: 'file_log.txt' }])

    enabled.length = 0
    pick('extra.txt')
    await waitFor(() => expect(uploads.resolve).toHaveLength(2))
    expect(enabled).toEqual([])
    await act(async () => uploads.resolve[1]!())
    await waitFor(() => expect(send).toBeEnabled())
    expect(latest.attachments).toEqual([{ fileId: 'file_log.txt' }, { fileId: 'file_extra.txt' }])
  })

  it('keeps both selections while waiting for the tray, even if the second finishes first', async () => {
    const view = render(<Composer showTray={false} />)
    pick('first.txt')
    pick('second.txt')
    view.rerender(<Composer />)

    await screen.findByText('second.txt', undefined, { timeout: 30_000 })
    await waitFor(() => expect(uploads.resolve).toHaveLength(2))
    await act(async () => uploads.resolve[1]!())
    const send = screen.getByRole('button', { name: 'Send' })
    expect(send).toBeDisabled()
    await act(async () => uploads.resolve[0]!())
    await waitFor(() => expect(send).toBeEnabled())
    expect(latest.attachments).toEqual([
      { fileId: 'file_first.txt' },
      { fileId: 'file_second.txt' },
    ])
  })
})
