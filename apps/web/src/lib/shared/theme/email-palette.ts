/**
 * The workspace brand as emails draw it: plain hex only, since mail clients
 * do not read oklch(), and checked against the white email card.
 */
import { pickedColour } from './base'
import { tryCssColorToHex } from './colors'
import { buttonOf, mixHex, readableText } from './expand'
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

/** A colour's alpha, 0 to 1: the 4th or 8th hex digits, or the 4th or after-slash function value. */
function alphaOf(colour: string): number {
  const value = colour.trim().toLowerCase()
  const hex = value.match(/^#?(?:[0-9a-f]{3}([0-9a-f])|[0-9a-f]{6}([0-9a-f]{2}))$/)
  if (hex) return hex[1] ? parseInt(hex[1] + hex[1], 16) / 255 : parseInt(hex[2]!, 16) / 255
  const fn = value.match(/^[a-z]+\(([^)]*)\)$/)
  const token = fn?.[1].split(/[\s,/]+/).filter(Boolean)[3]
  if (!token) return 1
  const n = parseFloat(token)
  if (Number.isNaN(n)) return 1
  return Math.min(1, Math.max(0, token.endsWith('%') ? n / 100 : n))
}

/**
 * The colour as it shows over the white email card, as hex: a see-through
 * colour blended with white. Null when it cannot be read or shows nothing.
 */
function solidOnCard(colour: string): string | null {
  const hex = tryCssColorToHex(colour)
  if (!hex) return null
  const alpha = alphaOf(colour)
  if (alpha <= 0) return null
  return alpha >= 1 ? hex : mixHex(hex, EMAIL_CARD, 1 - alpha)
}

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
  const stored = side ? pickedColour(side, 'primary') : undefined
  const picked = stored ? solidOnCard(stored) : null
  if (!side || !picked) return null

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
