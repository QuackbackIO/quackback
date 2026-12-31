// @vitest-environment happy-dom
/**
 * Shared parts on a right-to-left page: an address field and written text
 * keep their own direction, the calendar steps and points the way the reader
 * sees, and a command list names itself in the page's language.
 */
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { IntlProvider } from 'react-intl'
import { DirectionProvider } from '@base-ui/react/direction-provider'
import { Input } from '../input'
import { Calendar } from '../calendar'
import { Command, CommandList } from '../command'
import { OwnDirection } from '../own-direction'

afterEach(cleanup)

describe('Input', () => {
  it('reads an email, web address or phone number left to right', () => {
    render(
      <>
        <Input type="email" aria-label="email" />
        <Input type="url" aria-label="url" />
        <Input type="tel" aria-label="tel" />
        <Input aria-label="text" />
        <Input type="url" dir="auto" aria-label="chosen" />
      </>
    )
    expect(screen.getByLabelText('email').getAttribute('dir')).toBe('ltr')
    expect(screen.getByLabelText('url').getAttribute('dir')).toBe('ltr')
    expect(screen.getByLabelText('tel').getAttribute('dir')).toBe('ltr')
    expect(screen.getByLabelText('text').hasAttribute('dir')).toBe(false)
    expect(screen.getByLabelText('chosen').getAttribute('dir')).toBe('auto')
  })
})

describe('Input with a placeholder', () => {
  it('keeps the page direction for a right-to-left prose placeholder and an address one left to right', () => {
    render(
      <>
        <Input type="email" placeholder="عنوان البريد الإلكتروني الجديد" aria-label="prose" />
        <Input type="url" placeholder="https://" aria-label="address" />
        <Input type="email" placeholder="New email address" aria-label="english" />
      </>
    )
    const prose = screen.getByLabelText('prose')
    expect(prose.hasAttribute('dir')).toBe(false)
    // What is typed still reads left to right once the placeholder is gone.
    expect(prose.className).toContain('[&:not(:placeholder-shown)]:[direction:ltr]')
    expect(screen.getByLabelText('address').getAttribute('dir')).toBe('ltr')
    expect(screen.getByLabelText('english').getAttribute('dir')).toBe('ltr')
  })
})

describe('Calendar', () => {
  const month = new Date(2026, 10, 1)

  function renderIn(direction: 'ltr' | 'rtl') {
    return render(
      <DirectionProvider direction={direction}>
        <Calendar mode="single" defaultMonth={month} />
      </DirectionProvider>
    )
  }

  /** Which way each month button's chevron is drawn before any mirror. */
  function drawn(name: RegExp): 'left' | 'right' {
    const path = screen.getByRole('button', { name }).querySelector('path')!.getAttribute('d')!
    return /^M15\.75/.test(path) ? 'left' : 'right'
  }

  it('draws back as a left chevron and next as a right one in both directions', () => {
    renderIn('ltr')
    expect(drawn(/previous/i)).toBe('left')
    expect(drawn(/next/i)).toBe('right')
    cleanup()
    // The icons carry rtl:-scale-x-100, so right to left they turn outwards.
    renderIn('rtl')
    expect(drawn(/previous/i)).toBe('left')
    expect(drawn(/next/i)).toBe('right')
  })

  it("tells the day grid the page's direction, which its arrow keys follow", () => {
    const { container } = renderIn('rtl')
    expect(container.querySelector('[dir]')?.getAttribute('dir')).toBe('rtl')
    cleanup()
    const ltr = renderIn('ltr')
    expect(ltr.container.querySelector('[dir]')?.getAttribute('dir')).toBe('ltr')
  })
})

describe('CommandList', () => {
  it("names the list in the page's language", () => {
    render(
      <IntlProvider locale="de" messages={{ 'ui.command.suggestions': 'Vorschläge' }}>
        <Command>
          <CommandList />
        </Command>
      </IntlProvider>
    )
    expect(screen.getByRole('listbox').getAttribute('aria-label')).toBe('Vorschläge')
  })

  it('keeps the English name outside a provider', () => {
    render(
      <Command>
        <CommandList />
      </Command>
    )
    expect(screen.getByRole('listbox').getAttribute('aria-label')).toBe('Suggestions')
  })
})

describe('OwnDirection', () => {
  it('gives the text its own direction in a box that fits its line and cuts at its end', () => {
    render(
      <p dir="rtl">
        <OwnDirection>name@acme.example</OwnDirection>
      </p>
    )
    const text = screen.getByText('name@acme.example')
    expect(text.getAttribute('dir')).toBe('auto')
    expect(text.className).toContain('inline-block')
    expect(text.className).toContain('max-w-full')
    expect(text.className).toContain('truncate')
  })
})
