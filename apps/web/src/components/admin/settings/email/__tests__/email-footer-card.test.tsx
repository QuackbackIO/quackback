// @vitest-environment happy-dom
import '@testing-library/jest-dom/vitest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderInEnglish } from '@/test/english-intl'

/**
 * The Footer card on Settings > Email > Sender: the saved text in a textarea,
 * Save only when it changed, the cap, a failed save said plainly, and a saved
 * footer making every cached email preview read again.
 */

let stored = 'Northwind Labs Ltd'
const saves: string[] = []
let failWith: Error | null = null
const toastErr = vi.fn()

vi.mock('@/lib/server/functions/email-footer', () => ({
  getEmailFooterFn: vi.fn(async () => ({ footer: stored })),
  setEmailFooterFn: vi.fn(async ({ data }: { data: { footer: string } }) => {
    saves.push(data.footer)
    if (failWith) throw failWith
    stored = data.footer.trim()
    return { footer: stored }
  }),
}))
vi.mock('@/lib/client/error-notice', () => ({
  toastError: (...a: unknown[]) => toastErr(...a),
}))

const { EmailFooterCard } = await import('../email-footer-card')

let client: QueryClient
function renderCard() {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return renderInEnglish(
    <QueryClientProvider client={client}>
      <EmailFooterCard />
    </QueryClientProvider>
  )
}

beforeEach(() => {
  stored = 'Northwind Labs Ltd'
  saves.length = 0
  failWith = null
  toastErr.mockReset()
})
afterEach(cleanup)

describe('EmailFooterCard', () => {
  it('shows the saved footer under its label with the unsubscribe note', async () => {
    renderCard()
    const box = await screen.findByLabelText('Shown at the bottom of every email')
    await waitFor(() => expect(box).toHaveValue('Northwind Labs Ltd'))
    expect(screen.getByRole('heading', { name: 'Footer' })).toBeInTheDocument()
    expect(screen.getByText('Unsubscribe links always stay.')).toBeInTheDocument()
  })

  it('saves only a changed footer, then reads as saved', async () => {
    renderCard()
    const box = await screen.findByLabelText('Shown at the bottom of every email')
    await waitFor(() => expect(box).toHaveValue('Northwind Labs Ltd'))
    const save = screen.getByRole('button', { name: 'Save' })
    expect(save).toBeDisabled()

    fireEvent.change(box, { target: { value: 'Northwind Labs Ltd\n20 Station Road' } })
    expect(save).toBeEnabled()
    fireEvent.click(save)
    await waitFor(() => expect(saves).toEqual(['Northwind Labs Ltd\n20 Station Road']))
    await waitFor(() => expect(save).toBeDisabled())
  })

  it('can clear the footer', async () => {
    renderCard()
    const box = await screen.findByLabelText('Shown at the bottom of every email')
    await waitFor(() => expect(box).toHaveValue('Northwind Labs Ltd'))
    fireEvent.change(box, { target: { value: '' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(saves).toEqual(['']))
  })

  it('stops at the cap and counts only when close to it', async () => {
    renderCard()
    const box = await screen.findByLabelText('Shown at the bottom of every email')
    await waitFor(() => expect(box).toHaveValue('Northwind Labs Ltd'))
    expect(box).toHaveAttribute('maxlength', '300')
    expect(screen.queryByText(/\/ 300/)).toBeNull()
    fireEvent.change(box, { target: { value: 'a'.repeat(280) } })
    expect(screen.getByText('280 / 300')).toBeInTheDocument()
  })

  it('says a failed save plainly and keeps what was typed', async () => {
    failWith = new Error('boom')
    renderCard()
    const box = await screen.findByLabelText('Shown at the bottom of every email')
    await waitFor(() => expect(box).toHaveValue('Northwind Labs Ltd'))
    fireEvent.change(box, { target: { value: 'New words' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(toastErr).toHaveBeenCalled())
    expect(toastErr.mock.calls[0]![1]).toBe("Couldn't save the footer")
    expect(box).toHaveValue('New words')
    expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled()
  })

  it('makes cached email previews read again after a save', async () => {
    renderCard()
    const box = await screen.findByLabelText('Shown at the bottom of every email')
    await waitFor(() => expect(box).toHaveValue('Northwind Labs Ltd'))
    client.setQueryData(['email-preview', 'feedback.new_comment', 0], { html: 'old' })
    fireEvent.change(box, { target: { value: 'Different' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() =>
      expect(
        client.getQueryState(['email-preview', 'feedback.new_comment', 0])?.isInvalidated
      ).toBe(true)
    )
  })
})
