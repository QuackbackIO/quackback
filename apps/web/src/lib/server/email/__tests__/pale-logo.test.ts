/**
 * Whether a logo image reads on the white email card, from its own pixels:
 * the share of the logo drawn in inks that stand off white by at least the
 * contrast the logo editor uses (INK_SHOWS, 1.6:1), with a ground at all four
 * corners counted as a plate and not as the logo.
 *
 * The fixtures are real image files (fixtures/logos), decoded by the real
 * decoder.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { measureEmailLogoTone } from '../pale-logo'

const fixture = (name: string) =>
  new Uint8Array(readFileSync(join(__dirname, 'fixtures', 'logos', name)))

describe('measureEmailLogoTone', () => {
  it.each([
    ['white-on-transparent.png', 'pale'],
    ['white-half-alpha.png', 'pale'],
    ['light-grey-on-transparent.png', 'pale'],
    ['white-on-white.jpg', 'pale'],
    ['dark-mark-white-wordmark.png', 'pale'],
    ['dark-on-transparent.png', 'shows'],
    ['mid-grey-on-transparent.png', 'shows'],
    ['dark-half-alpha.png', 'shows'],
    ['dark-on-white.jpg', 'shows'],
    // The encodings image tools save logos in: a palette with a transparent
    // entry, and grey with alpha.
    ['white-palette.png', 'pale'],
    ['dark-palette.png', 'shows'],
    ['white-grey-alpha.png', 'pale'],
    ['dark-grey-alpha.png', 'shows'],
  ] as const)('%s is %s', async (name, tone) => {
    expect(await measureEmailLogoTone(fixture(name))).toBe(tone)
  })

  it('cannot judge a WebP (no decoder here reads it)', async () => {
    expect(await measureEmailLogoTone(fixture('white-on-transparent.webp'))).toBe('unknown')
  })

  it('cannot judge an SVG, which emails never show anyway', async () => {
    expect(await measureEmailLogoTone(fixture('white-on-transparent.svg'))).toBe('unknown')
  })

  it('cannot judge bytes that are no image', async () => {
    expect(await measureEmailLogoTone(new TextEncoder().encode('not an image at all'))).toBe(
      'unknown'
    )
  })

  it('a PNG cut off before its pixels draws nothing, so it counts as pale', async () => {
    const png = fixture('dark-on-transparent.png')
    expect(await measureEmailLogoTone(png.slice(0, 40))).toBe('pale')
  })
})
