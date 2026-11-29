/**
 * The workspace brand as emails draw it: plain hex only, since mail clients
 * do not read oklch(), and checked against the white email card.
 */
import { pickedColour } from './base'
import { tryCssColorToHex } from './colors'
import { buttonOf, readableText } from './expand'
import type { ThemeConfig } from './types'

/** Mirrors `EmailPalette` in packages/email/src/branding.ts. */
export interface EmailPalette {
  /** The button fill and accent bars. */
  primary: string
  /** The words on the button, reading on `primary` at 4.5:1. */
  primaryInk: string
  /** Links, reading on the white card at 4.5:1. */
  link: string
  /** The theme's corner radius in pixels, 0 to 12. */
  radiusPx: number
  buttonShape: 'pill' | 'rounded'
}

/** The corners an unbranded page draws (globals.css's 0.5rem). */
const DEFAULT_RADIUS_PX = 8
const MAX_RADIUS_PX = 12
const EMAIL_CARD = '#ffffff'

function radiusPxOf(radius: string | undefined): number {
  const match = radius?.trim().match(/^(\d*\.?\d+)(rem|px)$/)
  if (!match) return DEFAULT_RADIUS_PX
  const px = match[2] === 'rem' ? parseFloat(match[1]) * 16 : parseFloat(match[1])
  return Math.round(Math.min(MAX_RADIUS_PX, Math.max(0, px)))
}

/**
 * The email palette for a workspace's theme, or null when it has no main
 * colour of its own (its emails then keep the default look). The colour is the
 * one picked on the side visitors see: dark for a dark-only portal, else
 * light, falling back to the other side when that one has none.
 */
export function emailPaletteFromBranding(config: ThemeConfig | null): EmailPalette | null {
  if (!config) return null
  const sides =
    config.themeMode === 'dark' ? [config.dark, config.light] : [config.light, config.dark]
  const side = sides.find((palette) => palette && pickedColour(palette, 'primary'))
  const picked = side ? pickedColour(side, 'primary') : undefined
  if (!side || !picked) return null
  if (!tryCssColorToHex(picked)) return null

  const button = buttonOf(picked)
  const primary = tryCssColorToHex(button.fill)
  const primaryInk = tryCssColorToHex(button.ink)
  const link = tryCssColorToHex(readableText(picked, [EMAIL_CARD]))
  if (!primary || !primaryInk || !link) return null

  return {
    primary,
    primaryInk,
    link,
    radiusPx: radiusPxOf(side.radius),
    buttonShape: config.buttonShape === 'corners' ? 'rounded' : 'pill',
  }
}
