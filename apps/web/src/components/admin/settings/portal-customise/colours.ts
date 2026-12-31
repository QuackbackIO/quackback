/**
 * The Colours section's rules: the hex box and the swatches the picker
 * offers for each role. No warnings: whatever is picked, the portal's text
 * is worked out to read (expandTheme), and the colour picked is the one kept
 * and shown, with a line where it is drawn otherwise.
 */
import type { IntlShape } from 'react-intl'
import { tryCssColorToHex } from '@/lib/shared/theme'
import { pickedColour } from '@/lib/shared/theme/base'
import { luminance, type ColourMode, type ColourRole } from '@/lib/shared/theme/colour-setters'
import type { Palette } from '@/components/admin/settings/branding/theme-css'

/** A typed colour (`533AFD`, `#53f`, `rgb(83, 58, 253)` and so on) as hex, or null. */
export function parseColourInput(input: string): string | null {
  const value = input.trim()
  if (!value) return null
  return tryCssColorToHex(value)
}

/** Hex for any stored colour, or the fallback. */
export { hexOrNull, pickedHex } from '@/lib/shared/portal-customise/picked-hex'
import { hexOrNull, pickedHex } from '@/lib/shared/portal-customise/picked-hex'

/** Why a role's colour is drawn otherwise than picked, in one line; null when it is drawn as picked. */
export function drawnNote(intl: IntlShape, palette: Palette, role: ColourRole): string | null {
  if (role !== 'primary' && role !== 'foreground') return null
  const picked = hexOrNull(pickedColour(palette, role))
  const drawn = hexOrNull(palette[role])
  if (!picked || !drawn || picked === drawn) return null
  const darker = luminance(drawn) < luminance(picked)
  return intl.formatMessage(
    {
      id: 'admin.settings.portal.colours.drawnNote',
      defaultMessage:
        '{note, select, primaryDarker {Buttons are drawn a little deeper so their text reads.} primaryLighter {Buttons are drawn lighter so they show on the page.} textDarker {Text is drawn darker so it reads.} other {Text is drawn lighter so it reads.}}',
    },
    {
      note: `${role === 'primary' ? 'primary' : 'text'}${darker ? 'Darker' : 'Lighter'}`,
    }
  )
}

export interface Swatch {
  /** The swatch's name as a key (`blue`, `brandInk`, `site`), which the picker words. */
  name: string
  hex: string
}

const MAIN: Swatch[] = [
  { name: 'blue', hex: '#2563eb' },
  { name: 'indigo', hex: '#4f46e5' },
  { name: 'violet', hex: '#7c3aed' },
  { name: 'pink', hex: '#db2777' },
  { name: 'red', hex: '#e11d48' },
  { name: 'orange', hex: '#ea580c' },
  { name: 'gold', hex: '#ca8a04' },
  { name: 'green', hex: '#0e7c66' },
  { name: 'teal', hex: '#0f766e' },
  { name: 'black', hex: '#171717' },
]

const BACKGROUND: Record<ColourMode, Swatch[]> = {
  light: [
    { name: 'white', hex: '#ffffff' },
    { name: 'stone', hex: '#fafaf9' },
    { name: 'warm', hex: '#f8f6f1' },
    { name: 'cool', hex: '#f5f7fb' },
    { name: 'mint', hex: '#f3f8f5' },
  ],
  dark: [
    { name: 'black', hex: '#0a0a0a' },
    { name: 'graphite', hex: '#111317' },
    { name: 'night', hex: '#0b1220' },
  ],
}

const TEXT: Record<ColourMode, Swatch[]> = {
  light: [
    { name: 'black', hex: '#0a0a0a' },
    { name: 'ink', hex: '#111827' },
    { name: 'slate', hex: '#334155' },
  ],
  dark: [
    { name: 'white', hex: '#fafafa' },
    { name: 'mist', hex: '#e5e7eb' },
  ],
}

function mix(from: string, toward: string, amount: number): string {
  const ch = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16))
  const [a, b] = [ch(from), ch(toward)]
  return `#${a
    .map((c, i) => Math.round(c + (b[i]! - c) * amount))
    .map((c) => c.toString(16).padStart(2, '0'))
    .join('')}`
}

/**
 * The picker's swatches for a role: the site's colours first (from Import),
 * then the role's suggestions, a tint of the main colour for background and
 * text, ten at most and no repeats.
 */
export function roleSuggestions(
  role: ColourRole,
  mode: ColourMode,
  palette: Palette,
  siteColours: string[] = []
): Swatch[] {
  const primary = pickedHex(palette, 'primary')
  let suggested: Swatch[]
  if (role === 'primary') suggested = MAIN
  else if (role === 'background') {
    suggested = [...BACKGROUND[mode]]
    if (primary) {
      suggested.push({
        name: 'tinted',
        hex: mode === 'light' ? mix('#ffffff', primary, 0.05) : mix('#0a0a0a', primary, 0.08),
      })
    }
  } else if (role === 'header') {
    // The bar in the brand's colour, its ink, or a quiet dark one.
    suggested = [
      ...(primary ? [{ name: 'main', hex: primary }] : []),
      { name: 'black', hex: '#171717' },
      { name: 'navy', hex: '#0b1f3a' },
      { name: 'white', hex: '#ffffff' },
    ]
  } else {
    suggested = [...TEXT[mode]]
    if (primary) {
      suggested.push({
        name: mode === 'light' ? 'brandInk' : 'tinted',
        hex: mode === 'light' ? mix(primary, '#000000', 0.75) : mix('#fafafa', primary, 0.15),
      })
    }
  }
  const site = siteColours.flatMap((colour) => {
    const hex = tryCssColorToHex(colour)
    return hex ? [{ name: 'site', hex }] : []
  })
  const seen = new Set<string>()
  return [...site, ...suggested]
    .filter((swatch) => !seen.has(swatch.hex) && seen.add(swatch.hex))
    .slice(0, 10)
}

/** A swatch's name in the page language. */
export function swatchName(intl: IntlShape, name: string): string {
  return intl.formatMessage(
    {
      id: 'admin.settings.portal.colours.swatch',
      defaultMessage:
        '{name, select, blue {Blue} indigo {Indigo} violet {Violet} pink {Pink} red {Red} orange {Orange} gold {Gold} green {Green} teal {Teal} black {Black} white {White} stone {Stone} warm {Warm} cool {Cool} mint {Mint} graphite {Graphite} night {Night} ink {Ink} slate {Slate} mist {Mist} navy {Navy} main {Main colour} tinted {Tinted} brandInk {Brand ink} other {From your site}}',
    },
    { name }
  )
}
