/**
 * Colours of the cards above the closed launcher (greeting, What's new,
 * reply preview). Light is the white card they have always had; dark follows
 * the same light or dark choice as the launcher's own colours.
 */

export type CardScheme = 'light' | 'dark'

export interface CardPalette {
  surface: string
  /** Titles, names and the greeting. */
  ink: string
  /** Body text such as an excerpt or a reply. */
  text: string
  /** Secondary words: dates, placeholders, the dismiss ×. */
  muted: string
  /** Hairlines and the reply field's edge. */
  border: string
  /** The reply field's fill. */
  field: string
  shadow: string
}

const LIGHT: CardPalette = {
  surface: '#ffffff',
  ink: '#111827',
  text: '#4b5563',
  muted: '#6b7280',
  border: '#e5e7eb',
  field: '#ffffff',
  shadow: '0 12px 32px rgba(0,0,0,0.22), 0 4px 12px rgba(0,0,0,0.12)',
}

// A neutral dark card with an edge of its own, so it still separates from a
// dark host page. Every word passes AA on the surface.
const DARK: CardPalette = {
  surface: '#1c1c1f',
  ink: '#f4f4f5',
  text: '#d4d4d8',
  muted: '#a1a1aa',
  border: 'rgba(255,255,255,0.12)',
  field: '#26262a',
  shadow:
    '0 12px 32px rgba(0,0,0,0.5), 0 4px 12px rgba(0,0,0,0.35), 0 0 0 1px rgba(255,255,255,0.08)',
}

export const cardPalette = (scheme: CardScheme): CardPalette => (scheme === 'dark' ? DARK : LIGHT)
