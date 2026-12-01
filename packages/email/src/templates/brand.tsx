/**
 * Buttons, links and accent bars in the workspace brand.
 *
 * Templates are plain functions called before the branding provider wraps
 * them, so they cannot read the brand themselves; these components render
 * inside the provider and can. With no brand they draw exactly the default
 * styles.
 */
import type { CSSProperties, ReactNode } from 'react'
import { Button, Column, Link, Section } from '@react-email/components'
import { useEmailBranding, type EmailPalette } from '../branding'
import { button, colors, utils } from './shared-styles'

/** The filled button: the default one, or in the brand's fill, words and corners. */
export function brandButtonStyle(palette: EmailPalette | null | undefined): CSSProperties {
  if (!palette) return button.primary
  return {
    ...button.primary,
    backgroundColor: palette.primary,
    borderRadius: palette.buttonShape === 'pill' ? '9999px' : `${palette.radiusPx}px`,
    color: palette.primaryInk,
  }
}

function usePalette(): EmailPalette | null {
  return useEmailBranding().palette ?? null
}

export function BrandButton({ href, children }: { href: string; children: ReactNode }) {
  return (
    <Button style={brandButtonStyle(usePalette())} href={href}>
      {children}
    </Button>
  )
}

/**
 * A link in the brand's link colour. `style` is the link's look without a
 * brand (the default link style unless given); a brand changes its colour only.
 * `as="a"` draws a bare anchor, for the plain templates that use one.
 */
export function BrandLink({
  href,
  style = utils.link,
  as,
  children,
}: {
  href: string
  style?: CSSProperties
  as?: 'a'
  children: ReactNode
}) {
  const palette = usePalette()
  const linkStyle = palette ? { ...style, color: palette.link } : style
  if (as === 'a') {
    return (
      <a href={href} style={linkStyle}>
        {children}
      </a>
    )
  }
  return (
    <Link href={href} style={linkStyle}>
      {children}
    </Link>
  )
}

/** The thin bar beside a quoted message (a table column, which mail clients keep where they drop borders). */
export function AccentColumn() {
  const accent = usePalette()?.primary ?? colors.primary
  return <Column style={{ width: '3px', backgroundColor: accent, borderRadius: '2px' }} />
}

/** A quoted box with an accent line down its leading edge. */
export function AccentSection({ style, children }: { style: CSSProperties; children: ReactNode }) {
  const accent = usePalette()?.primary ?? colors.primary
  return <Section style={{ ...style, borderLeft: `3px solid ${accent}` }}>{children}</Section>
}
