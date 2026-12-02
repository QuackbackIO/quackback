// @vitest-environment happy-dom
/**
 * The Messenger's rating control matches the rating emails and the rating
 * page: the same five faces, each named by the same word, low to high, in
 * the customer's language.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { IntlProvider } from 'react-intl'
import { CSAT_FACES } from '@/lib/shared/db-types'
import { CsatFacePicker } from '../csat-face-picker'

afterEach(cleanup)

const WORDS = ['Very bad', 'Bad', 'Okay', 'Good', 'Great']

describe('CsatFacePicker', () => {
  it('shows the five faces with their words, named by the word, low to high', () => {
    render(
      <IntlProvider locale="en" messages={{}}>
        <CsatFacePicker onPick={vi.fn()} />
      </IntlProvider>
    )
    const buttons = screen.getAllByRole('button')
    expect(buttons.map((b) => b.textContent)).toEqual(
      CSAT_FACES.map((face, i) => `${face}${WORDS[i]}`)
    )
    for (const word of WORDS) {
      expect(screen.getByRole('button', { name: word, exact: true })).toBeInTheDocument()
    }
    expect(document.body.textContent).not.toContain('★')
  })

  it('a tap picks that rating', () => {
    const onPick = vi.fn()
    render(
      <IntlProvider locale="en" messages={{}}>
        <CsatFacePicker onPick={onPick} />
      </IntlProvider>
    )
    fireEvent.click(screen.getByRole('button', { name: 'Good' }))
    expect(onPick).toHaveBeenCalledWith(4)
  })

  it('names the faces in the customer language', () => {
    render(
      <IntlProvider locale="nl" messages={{ 'widget.csat.rating.okay': 'Gaat wel' }}>
        <CsatFacePicker onPick={vi.fn()} />
      </IntlProvider>
    )
    expect(screen.getByRole('button', { name: 'Gaat wel' })).toBeInTheDocument()
  })

  it('can be disabled while a rating is being sent', () => {
    render(
      <IntlProvider locale="en" messages={{}}>
        <CsatFacePicker onPick={vi.fn()} disabled />
      </IntlProvider>
    )
    for (const button of screen.getAllByRole('button')) expect(button).toBeDisabled()
  })
})
