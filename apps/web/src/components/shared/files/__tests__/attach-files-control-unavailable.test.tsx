// @vitest-environment happy-dom
/**
 * When the tray's chunk cannot be loaded, picked files are not dropped
 * without a word: the composer says so, holds the submit, and lets the
 * person remove them and carry on.
 */
import { describe, it, expect, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { IntlProvider } from 'react-intl'

vi.mock('../owner-attachments-field', () => {
  throw new Error('chunk failed to load')
})

const { useAttachFiles, AttachFilesButton, AttachFilesField, LazyPortalOwnerAttachmentsField } =
  await import('../attach-files-control')

type Initial = Parameters<typeof useAttachFiles>[0]

let latest: ReturnType<typeof useAttachFiles>
function Composer({ initial }: { initial?: Initial }) {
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
      <button type="submit" disabled={control.holdSubmit}>
        Send
      </button>
    </IntlProvider>
  )
}

describe('the tray cannot load', () => {
  it('says so, holds the submit, and lets the files be removed', async () => {
    render(<Composer />)
    const input = screen.getByTestId('attach-files-input') as HTMLInputElement
    Object.defineProperty(input, 'files', {
      value: [new File(['x'], 'log.txt', { type: 'text/plain' })],
      configurable: true,
    })
    fireEvent.change(input)

    expect(
      await screen.findByText(
        "Files can't be added right now. Remove them and try again.",
        undefined,
        {
          timeout: 10_000,
        }
      )
    ).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled()
    // The message shows as the tray renders; its report to the composer comes
    // in an effect just after. A click before that report lands would be
    // followed by it, holding the submit for files already removed.
    await waitFor(() => expect(latest.state?.hasErrors).toBe(true))

    fireEvent.click(screen.getByRole('button', { name: 'Remove files' }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Send' })).toBeEnabled(), {
      timeout: 10_000,
    })
    expect(latest.attachments).toBeUndefined()
  })

  it("does not hold an edit's save when nothing was picked", async () => {
    const initial = [
      {
        fileId: 'file_a',
        url: '/api/files/post/post_1/file_a',
        name: 'a.txt',
        contentType: 'text/plain',
        size: 3,
        family: 'text',
      },
    ] as Initial
    render(<Composer initial={initial} />)

    // Give the loader its retry, then check the save was never held.
    await new Promise((resolve) => setTimeout(resolve, 1500))
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByRole('button', { name: 'Send' })).toBeEnabled()
    expect(latest.attachments).toBeUndefined()
  })
})
