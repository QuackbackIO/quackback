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

    fireEvent.click(screen.getByRole('button', { name: 'Remove files' }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Send' })).toBeEnabled())
    expect(latest.attachments).toBeUndefined()
  })
})
