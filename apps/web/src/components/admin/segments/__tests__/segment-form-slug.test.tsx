import { renderInEnglish } from '@/test/english-intl'
// @vitest-environment happy-dom
/**
 * The segment form's slug field. Widget tokens and REST callers address a
 * segment by its slug, so the form sends one only when the person set it,
 * and warns before a saved slug is changed.
 */
import { describe, it, expect, vi } from 'vitest'
import { screen, fireEvent, waitFor } from '@testing-library/react'
import type { SegmentId } from '@quackback/ids'

vi.mock('@/lib/server/functions/admin', () => ({
  fetchSegmentAttributeValuesFn: vi.fn(async () => ({ values: [] })),
}))

import { SegmentFormDialog, type SegmentFormValues } from '../segment-form'

const EDITING = {
  id: 'segment_acme' as SegmentId,
  name: 'Acme',
  slug: 'acme',
  description: '',
  type: 'manual' as const,
  rules: { match: 'all' as const, conditions: [] },
}

function renderForm(props: Partial<Parameters<typeof SegmentFormDialog>[0]> = {}) {
  const onSubmit = vi.fn(async (_values: SegmentFormValues) => undefined)
  renderInEnglish(<SegmentFormDialog open onOpenChange={vi.fn()} onSubmit={onSubmit} {...props} />)
  return { onSubmit }
}

const slugInput = () => screen.getByLabelText('Slug') as HTMLInputElement
const nameInput = () => screen.getByLabelText('Name') as HTMLInputElement

describe('<SegmentFormDialog> slug', () => {
  it('suggests a slug from the name and sends none until it is edited', async () => {
    const { onSubmit } = renderForm()
    fireEvent.change(nameInput(), { target: { value: 'Beta Testers' } })
    expect(slugInput().value).toBe('beta-testers')

    fireEvent.click(screen.getByRole('button', { name: 'Create segment' }))
    await waitFor(() => expect(onSubmit).toHaveBeenCalled())
    expect(onSubmit.mock.calls[0][0]).toMatchObject({ name: 'Beta Testers', slug: undefined })
  })

  it('sends an edited slug on create', async () => {
    const { onSubmit } = renderForm()
    fireEvent.change(nameInput(), { target: { value: 'Acme Corp' } })
    fireEvent.change(slugInput(), { target: { value: 'acme' } })
    fireEvent.change(nameInput(), { target: { value: 'Acme Corporation' } })
    expect(slugInput().value).toBe('acme')

    fireEvent.click(screen.getByRole('button', { name: 'Create segment' }))
    await waitFor(() => expect(onSubmit).toHaveBeenCalled())
    expect(onSubmit.mock.calls[0][0]).toMatchObject({ slug: 'acme' })
  })

  it('refuses a malformed slug before sending', () => {
    renderForm()
    fireEvent.change(nameInput(), { target: { value: 'Acme' } })
    fireEvent.change(slugInput(), { target: { value: 'acme corp' } })
    expect(screen.getByText('Use only lowercase letters, digits and hyphens.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Create segment' })).toBeDisabled()
  })

  it('keeps the stored slug on edit and sends none when it is unchanged', async () => {
    const { onSubmit } = renderForm({ initialValues: EDITING })
    expect(slugInput().value).toBe('acme')
    fireEvent.change(nameInput(), { target: { value: 'Acme Corporation' } })
    expect(slugInput().value).toBe('acme')
    expect(screen.queryByText(/will stop matching this segment/)).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))
    await waitFor(() => expect(onSubmit).toHaveBeenCalled())
    expect(onSubmit.mock.calls[0][0]).toMatchObject({ name: 'Acme Corporation', slug: undefined })
  })

  it('warns when a saved slug is changed, and sends the new one', async () => {
    const { onSubmit } = renderForm({ initialValues: EDITING })
    fireEvent.change(slugInput(), { target: { value: 'globex' } })
    expect(
      screen.getByText(
        'Widget sign-ins that still send the old slug will stop matching this segment.'
      )
    ).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))
    await waitFor(() => expect(onSubmit).toHaveBeenCalled())
    expect(onSubmit.mock.calls[0][0]).toMatchObject({ slug: 'globex' })
  })

  it('shows a refused save under the form and stays open', async () => {
    const onSubmit = vi.fn(async () => {
      throw Object.assign(new Error('A segment with slug "acme" already exists'), {
        code: 'DUPLICATE_SLUG',
      })
    })
    renderForm({ onSubmit })
    fireEvent.change(nameInput(), { target: { value: 'Acme' } })
    fireEvent.click(screen.getByRole('button', { name: 'Create segment' }))
    expect((await screen.findByRole('alert')).textContent).toMatch(/already/)
    expect(screen.getByRole('button', { name: 'Create segment' })).toBeEnabled()
  })
})
