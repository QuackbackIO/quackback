import { useMemo } from 'react'
import { PortalBrandMark } from './portal-brand-mark'
import { readConfigFontSans } from '@/lib/shared/theme'
import { generateWorkspaceThemeCSS } from '@/lib/shared/theme/generator'
import { escapeInlineStyle } from '@/lib/shared/safe-inline-content'
import { useWorkspaceSettings } from '@/lib/client/hooks/use-root-context'
import { useBrandingFont } from '@/lib/client/hooks/use-branding-font'

interface PortalAuthShellProps {
  heading: React.ReactNode
  subheading?: React.ReactNode
  children: React.ReactNode
  footer?: React.ReactNode
}

/**
 * Shared layout for public-portal auth pages (`/auth/login`,
 * `/auth/signup`, `/auth/reset-password`).
 *
 * Renders the same branded shell the portal layout (`_portal.tsx`)
 * applies to in-portal routes: workspace theme CSS variables, brand
 * fonts, and the custom CSS override slot. Auth routes sit outside
 * `_portal` (they shouldn't render the PortalHeader nav), so we
 * re-inject the theme here so the visual handoff to a signed-in
 * portal page is seamless.
 *
 * Centered card-less pattern matching the major B2B incumbents
 * (Linear, Stripe, Vercel): brand mark anchored at top, headline +
 * optional subheading, the form, then a footer for the cross-link.
 */
export function PortalAuthShell({ heading, subheading, children, footer }: PortalAuthShellProps) {
  const settings = useWorkspaceSettings()
  const brandingConfig = settings?.brandingConfig
  const customCss = settings?.customCss ?? ''

  // These pages sit outside the portal layout, so they load the font themselves.
  useBrandingFont(customCss, readConfigFontSans(brandingConfig))

  const themeStyles = useMemo(() => generateWorkspaceThemeCSS(brandingConfig), [brandingConfig])

  return (
    <div
      data-visitor=""
      className="relative min-h-screen flex items-center justify-center px-4 py-12 overflow-hidden"
    >
      {themeStyles && (
        <style dangerouslySetInnerHTML={{ __html: escapeInlineStyle(themeStyles) }} />
      )}
      {customCss && <style dangerouslySetInnerHTML={{ __html: escapeInlineStyle(customCss) }} />}
      <div
        aria-hidden
        className="pointer-events-none absolute inset-x-0 top-0 h-[40vh] bg-[radial-gradient(ellipse_at_top,_var(--primary)/0.08,_transparent_60%)]"
      />
      <div className="relative w-full max-w-sm space-y-10">
        <div className="flex flex-col items-center gap-8 text-center">
          <PortalBrandMark />
          <div className="space-y-2">
            <h1 className="text-3xl font-semibold tracking-tight">{heading}</h1>
            {subheading && (
              <p className="text-sm text-muted-foreground leading-relaxed max-w-[36ch] mx-auto">
                {subheading}
              </p>
            )}
          </div>
        </div>
        {children}
        {footer}
      </div>
    </div>
  )
}
