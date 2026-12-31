// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { screen, fireEvent, waitFor, within } from '@testing-library/react'
import { renderInEnglish } from '@/test/english-intl'

import { TrustedSendersCard } from '../trusted-senders-card'

const ENTRIES = ['jane@acme.com', 'partner.io']

describe('<TrustedSendersCard>', () => {
  const onSave = vi.fn()

  beforeEach(() => {
    vi.clearAllMocks()
    onSave.mockResolvedValue(undefined)
  })

  it('lists the current trusted entries', () => {
    renderInEnglish(<TrustedSendersCard entries={ENTRIES} onSave={onSave} />)
    expect(screen.getByText('jane@acme.com')).toBeTruthy()
    expect(screen.getByText('partner.io')).toBeTruthy()
  })

  it('adds a normalized entry via the Add button', async () => {
    renderInEnglish(<TrustedSendersCard entries={ENTRIES} onSave={onSave} />)
    fireEvent.change(screen.getByLabelText(/add trusted sender/i), {
      target: { value: '  Bob@Example.COM ' },
    })
    fireEvent.click(screen.getByRole('button', { name: /^add$/i }))
    await waitFor(() => expect(onSave).toHaveBeenCalledWith([...ENTRIES, 'bob@example.com']))
  })

  it('adds an entry on Enter', async () => {
    renderInEnglish(<TrustedSendersCard entries={[]} onSave={onSave} />)
    const input = screen.getByLabelText(/add trusted sender/i)
    fireEvent.change(input, { target: { value: 'acme.com' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    await waitFor(() => expect(onSave).toHaveBeenCalledWith(['acme.com']))
  })

  it('removes an entry only after the delete confirmation', async () => {
    renderInEnglish(<TrustedSendersCard entries={ENTRIES} onSave={onSave} />)
    fireEvent.click(screen.getByRole('button', { name: /remove jane@acme\.com/i }))
    expect(onSave).not.toHaveBeenCalled()
    const dialog = await screen.findByRole('alertdialog')
    expect(within(dialog).getByText('Delete sender?')).toBeTruthy()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete sender' }))
    await waitFor(() => expect(onSave).toHaveBeenCalledWith(['partner.io']))
  })

  it('keeps the entry when the confirmation is cancelled', async () => {
    renderInEnglish(<TrustedSendersCard entries={ENTRIES} onSave={onSave} />)
    fireEvent.click(screen.getByRole('button', { name: /remove jane@acme\.com/i }))
    const dialog = await screen.findByRole('alertdialog')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    expect(onSave).not.toHaveBeenCalled()
  })

  it('says so quietly when the list is empty', () => {
    renderInEnglish(<TrustedSendersCard entries={[]} onSave={onSave} />)
    expect(screen.getByText('No trusted senders yet.')).toBeTruthy()
    expect(screen.queryByText(/spam classification/)).toBeNull()
  })

  it('rejects an implausible entry without saving', () => {
    renderInEnglish(<TrustedSendersCard entries={ENTRIES} onSave={onSave} />)
    fireEvent.change(screen.getByLabelText(/add trusted sender/i), {
      target: { value: 'not an address' },
    })
    fireEvent.click(screen.getByRole('button', { name: /^add$/i }))
    expect(onSave).not.toHaveBeenCalled()
    expect(screen.getByText(/valid email address or domain/i)).toBeTruthy()
  })

  it('rejects a duplicate entry without saving', () => {
    renderInEnglish(<TrustedSendersCard entries={ENTRIES} onSave={onSave} />)
    fireEvent.change(screen.getByLabelText(/add trusted sender/i), {
      target: { value: 'JANE@acme.com' },
    })
    fireEvent.click(screen.getByRole('button', { name: /^add$/i }))
    expect(onSave).not.toHaveBeenCalled()
    expect(screen.getByText(/already on the list/i)).toBeTruthy()
  })
})
