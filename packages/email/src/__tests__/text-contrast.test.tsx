/**
 * The shared footer line ("You received this email because...") reads at WCAG
 * AA (4.5:1) on the white card, in every email that has one.
 */
import { describe, expect, it } from 'vitest'
import { render } from '@react-email/components'
import { TEMPLATE_SAMPLES } from './template-fixtures'
import { typography } from '../templates/shared-styles'

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!
}

const onWhite = (hex: string) => 1.05 / (luminance(hex) + 0.05)

describe('the email footer line', () => {
  it('its colour reads at 4.5:1 or more on white', () => {
    expect(onWhite(typography.footer.color)).toBeGreaterThanOrEqual(4.5)
  })

  it.each(TEMPLATE_SAMPLES.map((s) => [s.name, s] as const))(
    '%s draws its footer in that colour',
    async (_, sample) => {
      const html = await render(sample.element())
      // Every paragraph in the footer's own style (13px, centred).
      const footers = [...html.matchAll(/<p[^>]*style="([^"]*)"/g)]
        .map((m) => m[1]!)
        .filter((style) => style.includes('font-size:13px') && style.includes('text-align:center'))
      for (const style of footers) {
        const colour = style.match(/(?:^|;)color:(#[0-9a-fA-F]{6})/)?.[1]
        if (colour) expect(onWhite(colour)).toBeGreaterThanOrEqual(4.5)
      }
    }
  )
})
