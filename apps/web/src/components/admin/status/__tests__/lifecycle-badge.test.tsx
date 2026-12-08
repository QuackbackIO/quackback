// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, screen } from '@testing-library/react'
import { renderInEnglish } from '@/test/english-intl'
import { LifecycleBadge, LifecycleText } from '../status-incident-fields'

afterEach(cleanup)

describe('LifecycleBadge', () => {
  it.each(['resolved', 'completed'] as const)('shows %s as quiet text, not a badge', (status) => {
    renderInEnglish(<LifecycleBadge status={status} />)
    const el = screen.getByText(status === 'resolved' ? 'Resolved' : 'Completed')
    expect(el.getAttribute('data-slot')).not.toBe('badge')
    expect(el.className).toContain('text-muted-foreground')
  })

  it('keeps a badge for an incident that is still open', () => {
    renderInEnglish(<LifecycleBadge status="investigating" />)
    expect(screen.getByText('Investigating').getAttribute('data-slot')).toBe('badge')
  })
})

describe('LifecycleText', () => {
  it('shows an open lifecycle as quiet text in its tone, with a dot, not a badge', () => {
    renderInEnglish(<LifecycleText status="identified" />)
    const label = screen.getByText('Identified')
    const el = label.closest('[data-lifecycle]')!
    expect(el.getAttribute('data-lifecycle')).toBe('identified')
    expect(el.querySelector('[data-slot="badge"]')).toBeNull()
    expect(el.className).toContain('text-warning')
    expect(el.querySelector('span[aria-hidden="true"]')).toBeTruthy()
  })

  it('shows a finished one muted', () => {
    renderInEnglish(<LifecycleText status="resolved" />)
    expect(screen.getByText('Resolved').closest('[data-lifecycle]')!.className).toContain(
      'text-muted-foreground'
    )
  })
})
