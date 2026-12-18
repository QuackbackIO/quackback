/**
 * Emails take the workspace's main colour as plain hex: a button fill with
 * words that read on it, a link colour that reads on the white email card, and
 * the button corners. A workspace with no main colour of its own gets null, so
 * its emails keep the default look.
 */
import { describe, expect, it } from 'vitest'
import { emailPaletteFromBranding } from '../email-palette'
import { contrastOf } from '../expand'

const HEX = /^#[0-9a-f]{6}$/

describe('emailPaletteFromBranding', () => {
  it('is null when no brand is set', () => {
    expect(emailPaletteFromBranding(null)).toBeNull()
    expect(emailPaletteFromBranding({})).toBeNull()
    expect(emailPaletteFromBranding({ themeMode: 'dark', buttonShape: 'corners' })).toBeNull()
    expect(emailPaletteFromBranding({ light: { radius: '1rem' }, dark: {} })).toBeNull()
  })

  it('uses the light colour for light and user modes', () => {
    const config = { light: { primary: '#2563eb' }, dark: { primary: '#f97316' } }
    expect(emailPaletteFromBranding({ ...config, themeMode: 'light' })?.primary).toBe('#2563eb')
    expect(emailPaletteFromBranding({ ...config, themeMode: 'user' })?.primary).toBe('#2563eb')
    expect(emailPaletteFromBranding(config)?.primary).toBe('#2563eb')
  })

  it('uses the dark colour for a dark-only portal', () => {
    const palette = emailPaletteFromBranding({
      themeMode: 'dark',
      light: { primary: '#2563eb' },
      dark: { primary: '#f97316' },
    })
    expect(palette?.primary).toBe('#f97316')
  })

  it('uses the other side when the shown side has no colour', () => {
    expect(
      emailPaletteFromBranding({ themeMode: 'dark', light: { primary: '#2563eb' } })?.primary
    ).toBe('#2563eb')
    expect(emailPaletteFromBranding({ dark: { primary: '#f97316' } })?.primary).toBe('#f97316')
  })

  it('starts from the colour picked, not the one drawn for it', () => {
    const palette = emailPaletteFromBranding({
      light: { primary: '#1d4ed8', pickedPrimary: '#ffd43b' },
    })
    // Yellow keeps its fill and takes dark words.
    expect(palette?.primary).toBe('#ffd43b')
  })

  it('turns oklch and other formats into hex, words included', () => {
    const palette = emailPaletteFromBranding({ light: { primary: 'oklch(0.55 0.2 260)' } })
    expect(palette).not.toBeNull()
    expect(palette!.primary).toMatch(HEX)
    expect(palette!.primaryInk).toMatch(HEX)
    expect(palette!.link).toMatch(HEX)
    const rgb = emailPaletteFromBranding({ light: { primary: 'rgb(37, 99, 235)' } })
    expect(rgb!.primary).toBe('#2563eb')
  })

  it('is null, not black, for a colour that cannot be read', () => {
    expect(emailPaletteFromBranding({ light: { primary: 'not-a-colour' } })).toBeNull()
    expect(emailPaletteFromBranding({ light: { primary: 'oklch(1e999 0 0)' } })).toBeNull()
  })

  it('draws a see-through colour as it shows over the white card, not at full strength', () => {
    const palette = (primary: string) => emailPaletteFromBranding({ light: { primary } })
    // #2563eb at half strength over white is #92b1f5.
    const half = palette('#92b1f5')
    expect(half).not.toEqual(palette('#2563eb'))
    expect(palette('#2563eb80')).toEqual(half)
    expect(palette('rgba(37, 99, 235, 0.5)')).toEqual(half)
    expect(palette('rgb(37 99 235 / 50%)')).toEqual(half)
    expect(palette('#00f8')).toEqual(palette('#7777ff'))
    // Fully opaque alpha changes nothing.
    expect(palette('#2563ebff')).toEqual(palette('#2563eb'))
    expect(palette('rgba(37, 99, 235, 1)')).toEqual(palette('#2563eb'))
  })

  it('is null for a fully transparent colour', () => {
    expect(emailPaletteFromBranding({ light: { primary: '#2563eb00' } })).toBeNull()
    expect(emailPaletteFromBranding({ light: { primary: 'rgba(37, 99, 235, 0)' } })).toBeNull()
  })

  it.each([
    ['yellow', '#ffd43b'],
    ['teal', '#14b8a6'],
    ['indigo', '#6366f1'],
    ['near-white', '#f8fafc'],
    ['near-black', '#0a0a0a'],
    ['red', 'oklch(0.63 0.26 29)'],
    ['lime', '#a3e635'],
  ])('gives %s a button whose words read at 4.5:1 and a link that reads on white', (_, c) => {
    const palette = emailPaletteFromBranding({ light: { primary: c } })!
    expect(palette.primary).toMatch(HEX)
    expect(palette.primaryInk).toMatch(HEX)
    expect(contrastOf(palette.primary, palette.primaryInk)).toBeGreaterThanOrEqual(4.5)
    expect(contrastOf(palette.link, '#ffffff')).toBeGreaterThanOrEqual(4.5)
  })

  it('darkens a mid-tone fill for white words rather than turning them black', () => {
    // Teal 600: white words reach 3.7:1 on it, short of 4.5.
    const palette = emailPaletteFromBranding({ light: { primary: '#0d9488' } })!
    expect(palette.primary).not.toBe('#0d9488')
    expect(contrastOf(palette.primaryInk, '#ffffff')).toBeLessThan(1.2)
  })

  it('reads the corners from the theme radius in pixels, within 0 to 12', () => {
    const p = (radius?: string) =>
      emailPaletteFromBranding({ light: { primary: '#2563eb', ...(radius ? { radius } : {}) } })!
        .radiusPx
    expect(p()).toBe(8)
    expect(p('0.5rem')).toBe(8)
    expect(p('0.25rem')).toBe(4)
    expect(p('0rem')).toBe(0)
    expect(p('2rem')).toBe(12)
    expect(p('6px')).toBe(6)
    expect(p('wide')).toBe(8)
  })

  it('reads the button shape, pill unless corners are chosen', () => {
    const config = { light: { primary: '#2563eb' } }
    expect(emailPaletteFromBranding(config)!.buttonShape).toBe('pill')
    expect(emailPaletteFromBranding({ ...config, buttonShape: 'pill' })!.buttonShape).toBe('pill')
    expect(emailPaletteFromBranding({ ...config, buttonShape: 'corners' })!.buttonShape).toBe(
      'rounded'
    )
  })
})
