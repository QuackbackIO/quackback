// @vitest-environment happy-dom
/**
 * The rating badge in the conversation header stays on one line: "Very bad"
 * must never wrap into "Very" over "bad". Where space is tight it shows only
 * the face, and the word stays in its accessible name and tooltip.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, screen } from '@testing-library/react'
import { renderInEnglish } from '@/test/english-intl'
import { CsatBadge } from '../csat-summary'

afterEach(cleanup)

describe('<CsatBadge>', () => {
  it('never wraps, and names the rating in words', () => {
    renderInEnglish(<CsatBadge rating={1} />)
    const badge = screen.getByRole('img', { name: 'Very bad, 1 of 5' })
    expect(badge.className).toMatch(/\bwhitespace-nowrap\b/)
    expect(badge.getAttribute('title')).toBe('Very bad, 1 of 5')
  })

  it('compact shows only the face, with the word kept for screen readers', () => {
    renderInEnglish(<CsatBadge rating={2} compact />)
    const badge = screen.getByRole('img', { name: 'Bad, 2 of 5' })
    expect(badge.textContent).toBe('🙁')
  })
})
