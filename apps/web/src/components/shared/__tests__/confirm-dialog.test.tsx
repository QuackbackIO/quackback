// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { ConfirmDialog } from '../confirm-dialog'

describe('ConfirmDialog', () => {
  it('keeps the dialog open for an async confirm and ignores a second click', async () => {
    let resolveConfirm: (() => void) | undefined
    const onConfirm = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveConfirm = resolve
        })
    )
    const onOpenChange = vi.fn()

    render(
      <ConfirmDialog
        open
        onOpenChange={onOpenChange}
        title="Rotate?"
        confirmLabel="Rotate now"
        onConfirm={onConfirm}
      />
    )

    const confirm = screen.getByRole('button', { name: 'Rotate now' })
    fireEvent.click(confirm)
    fireEvent.click(confirm)

    expect(onConfirm).toHaveBeenCalledOnce()
    expect(onOpenChange).not.toHaveBeenCalled()
    expect(confirm).toBeDisabled()

    resolveConfirm?.()
    await waitFor(() => {
      expect(confirm).not.toBeDisabled()
    })
  })

  it('ignores Escape during an async confirmation and allows it after failure', async () => {
    const request = Promise.withResolvers<void>()
    const onOpenChange = vi.fn()
    render(
      <ConfirmDialog
        open
        onOpenChange={onOpenChange}
        title="Delete entry?"
        confirmLabel="Delete"
        onConfirm={() => request.promise}
      />
    )
    const confirm = screen.getByRole('button', { name: 'Delete' })
    const dialog = screen.getByRole('alertdialog')
    fireEvent.click(confirm)
    fireEvent.keyDown(dialog, { key: 'Escape' })
    expect(onOpenChange).not.toHaveBeenCalled()
    expect(confirm).toBeDisabled()

    request.reject(new Error('offline'))
    await waitFor(() => expect(confirm).not.toBeDisabled())
    fireEvent.keyDown(dialog, { key: 'Escape' })
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false))
  })

  it('gives keyboard focus back to the confirm button when a failed action leaves it open', async () => {
    const request = Promise.withResolvers<void>()
    render(
      <ConfirmDialog
        open
        onOpenChange={vi.fn()}
        title="Delete entry?"
        confirmLabel="Delete"
        onConfirm={() => request.promise}
      />
    )
    const confirm = screen.getByRole('button', { name: 'Delete' })
    confirm.focus()
    fireEvent.click(confirm)
    // The disabled button cannot hold focus, so it falls back to the dialog.
    await waitFor(() => expect(confirm).toBeDisabled())
    screen.getByRole('alertdialog').focus()
    expect(document.activeElement).not.toBe(confirm)
    request.reject(new Error('offline'))
    await waitFor(() => expect(document.activeElement).toBe(confirm))
  })

  it('leaves focus where the person moved it during the action', async () => {
    const request = Promise.withResolvers<void>()
    render(
      <ConfirmDialog
        open
        onOpenChange={vi.fn()}
        title="Delete entry?"
        confirmLabel="Delete"
        onConfirm={() => request.promise}
      >
        <input aria-label="Reason" />
      </ConfirmDialog>
    )
    const confirm = screen.getByRole('button', { name: 'Delete' })
    fireEvent.click(confirm)
    screen.getByLabelText('Reason').focus()
    request.resolve()
    await waitFor(() => expect(confirm).not.toBeDisabled())
    expect(document.activeElement).toBe(screen.getByLabelText('Reason'))
  })

  it('does not reject when the async confirm fails', async () => {
    const onConfirm = vi.fn(() => Promise.reject(new Error('nope')))

    render(
      <ConfirmDialog
        open
        onOpenChange={vi.fn()}
        title="Rotate?"
        confirmLabel="Rotate now"
        onConfirm={onConfirm}
      />
    )

    fireEvent.click(screen.getByRole('button', { name: 'Rotate now' }))
    await waitFor(() => {
      expect(onConfirm).toHaveBeenCalledOnce()
    })
    expect(screen.getByText('Rotate?')).toBeInTheDocument()
  })

  it('lets a sync confirm close the dialog', () => {
    const onConfirm = vi.fn()

    render(
      <ConfirmDialog
        open
        onOpenChange={vi.fn()}
        title="Delete?"
        confirmLabel="Delete"
        onConfirm={onConfirm}
      />
    )

    fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
    expect(onConfirm).toHaveBeenCalledOnce()
  })

  it('keeps the confirm action disabled while confirmDisabled is set', () => {
    const onConfirm = vi.fn()
    const { rerender } = render(
      <ConfirmDialog
        open
        onOpenChange={vi.fn()}
        title="Delete board?"
        confirmLabel="Delete board"
        confirmDisabled
        onConfirm={onConfirm}
      />
    )
    const confirm = screen.getByRole('button', { name: 'Delete board' })
    expect(confirm).toBeDisabled()
    fireEvent.click(confirm)
    expect(onConfirm).not.toHaveBeenCalled()

    rerender(
      <ConfirmDialog
        open
        onOpenChange={vi.fn()}
        title="Delete board?"
        confirmLabel="Delete board"
        confirmDisabled={false}
        onConfirm={onConfirm}
      />
    )
    expect(screen.getByRole('button', { name: 'Delete board' })).not.toBeDisabled()
  })
})
