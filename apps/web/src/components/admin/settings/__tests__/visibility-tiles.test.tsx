// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { VisibilityTiles } from '../visibility-tiles'
import en from '@/locales/en.json'
import de from '@/locales/de.json'
import ar from '@/locales/ar.json'

afterEach(cleanup)

const options = [
  { value: 'everyone', title: 'Everyone', description: 'Anyone with the link' },
  { value: 'signedIn', title: 'Signed-in users', description: 'Only people who sign in' },
  { value: 'segments', title: 'Specific segments', description: 'Pick segments', disabled: true },
]

describe('VisibilityTiles', () => {
  it('shows each title and description', () => {
    render(<VisibilityTiles name="v" value="everyone" onChange={() => {}} options={options} />)
    expect(screen.getByText('Signed-in users')).toBeTruthy()
    expect(screen.getByText('Only people who sign in')).toBeTruthy()
  })

  it('exposes the selected tile with aria-checked', () => {
    render(<VisibilityTiles name="v" value="signedIn" onChange={() => {}} options={options} />)
    expect(
      screen.getByRole('radio', { name: /Signed-in users/ }).getAttribute('aria-checked')
    ).toBe('true')
    expect(screen.getByRole('radio', { name: /Everyone/ }).getAttribute('aria-checked')).toBe(
      'false'
    )
  })

  it('calls onChange with the clicked tile value', async () => {
    const onChange = vi.fn()
    render(<VisibilityTiles name="v" value="everyone" onChange={onChange} options={options} />)
    await userEvent.setup().click(screen.getByText('Signed-in users'))
    expect(onChange).toHaveBeenCalledWith('signedIn')
  })

  it('cannot choose a disabled option', async () => {
    const onChange = vi.fn()
    render(<VisibilityTiles name="v" value="everyone" onChange={onChange} options={options} />)
    await userEvent.setup().click(screen.getByText('Specific segments'))
    expect(onChange).not.toHaveBeenCalled()
  })

  it('disables every tile when disabled', async () => {
    const onChange = vi.fn()
    render(
      <VisibilityTiles name="v" value="everyone" onChange={onChange} options={options} disabled />
    )
    await userEvent.setup().click(screen.getByText('Signed-in users'))
    expect(onChange).not.toHaveBeenCalled()
  })

  it('marks the selected tile for styling', () => {
    render(<VisibilityTiles name="v" value="everyone" onChange={() => {}} options={options} />)
    const tiles = document.querySelectorAll('[data-slot="visibility-tile"]')
    expect(tiles[0].getAttribute('data-selected')).toBe('true')
    expect(tiles[1].getAttribute('data-selected')).toBe('false')
  })

  it('is named by the heading it points at', () => {
    render(
      <>
        <p id="who">Who can see it</p>
        <VisibilityTiles
          name="v"
          value="everyone"
          onChange={() => {}}
          options={options}
          aria-labelledby="who"
        />
      </>
    )
    expect(screen.getByRole('radiogroup', { name: 'Who can see it' })).toBeTruthy()
  })

  it('renders what an option asks for directly under its tile', () => {
    render(
      <VisibilityTiles
        name="v"
        value="everyone"
        onChange={() => {}}
        options={options}
        renderAfter={(value) => (value === 'everyone' ? <span>under everyone</span> : null)}
      />
    )
    const tiles = document.querySelectorAll('[data-slot="visibility-tile"]')
    expect(tiles[0].nextElementSibling?.textContent).toBe('under everyone')
    expect(tiles[1].nextElementSibling).toBe(tiles[2])
  })

  it('can keep each description to one line, whole on hover', () => {
    render(
      <VisibilityTiles
        name="v"
        value="everyone"
        onChange={() => {}}
        options={options}
        truncateDescriptions
      />
    )
    const description = screen.getByText('Anyone with the link')
    expect(description.className).toContain('truncate')
    expect(description.className).not.toContain('wrap-anywhere')
    expect(description.getAttribute('title')).toBe('Anyone with the link')
  })

  it('centres a tile that has no description, wraps one that has', () => {
    render(
      <VisibilityTiles
        name="v"
        value="a"
        onChange={() => {}}
        options={[
          { value: 'a', title: 'Alone' },
          { value: 'b', title: 'Described', description: 'a.very.long.hostname.example.com' },
        ]}
      />
    )
    const tiles = document.querySelectorAll('[data-slot="visibility-tile"]')
    expect(tiles[0].className).toContain('items-center')
    expect(tiles[1].className).toContain('items-start')
    expect(screen.getByText('a.very.long.hostname.example.com').className).toContain(
      'wrap-anywhere'
    )
  })

  it('names the audiences alike on the changelog and status page settings, in every language', () => {
    for (const catalog of [en, de, ar] as Record<string, string>[]) {
      for (const tier of ['everyone', 'signedIn']) {
        expect(catalog[`admin.settings.changelogSettings.visibility.${tier}`]).toBe(
          catalog[`admin.settings.statusPage.visibility.${tier}`]
        )
      }
    }
    expect((en as Record<string, string>)['admin.settings.statusPage.visibility.segments']).toBe(
      'Specific segments'
    )
  })

  it('lays the tiles three across from md up, stacked on a phone, only when asked', () => {
    const { rerender } = render(
      <VisibilityTiles
        name="v"
        value="everyone"
        onChange={() => {}}
        options={options}
        threeAcross
      />
    )
    expect(screen.getByRole('radiogroup').className).toContain('md:grid-cols-3')
    rerender(<VisibilityTiles name="v" value="everyone" onChange={() => {}} options={options} />)
    expect(screen.getByRole('radiogroup').className).not.toContain('md:grid-cols-3')
  })

  it('marks the selected tile without a heavy ring', () => {
    render(<VisibilityTiles name="v" value="everyone" onChange={() => {}} options={options} />)
    const tile = document.querySelector('[data-selected="true"]')!
    expect(tile.className).not.toContain('ring-1')
  })
})
