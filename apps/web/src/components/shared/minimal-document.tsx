import type { ReactNode } from 'react'
import { HeadContent, useRouter } from '@tanstack/react-router'
import { ErrorPageBrandContext } from '@/components/shared/error-page-brand-context'
import { resolveDocumentTheme, SYSTEM_THEME_SCRIPT } from '@/lib/shared/theme'
import { CSP_NONCE_META_PROPERTY } from '@/lib/shared/csp-nonce'

/** The document rendered when the root document itself fails, with no route context. */
export function MinimalDocument({ children }: Readonly<{ children: ReactNode }>) {
  // No route context here, so the theme is unknown, so fall back to the same
  // OS-driven canvas the helper uses for `system`, so the error page doesn't
  // white-flash either.
  const { colorScheme } = resolveDocumentTheme('system')
  // Rendered as a last resort, possibly outside the router.
  const nonce = useRouter({ warn: false })?.options.ssr?.nonce
  return (
    <html lang="en" style={{ colorScheme }} suppressHydrationWarning>
      <head>
        {nonce && <meta property={CSP_NONCE_META_PROPERTY} content={nonce} />}
        <script nonce={nonce} dangerouslySetInnerHTML={{ __html: SYSTEM_THEME_SCRIPT }} />
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <title>Something went wrong</title>
        <HeadContent />
      </head>
      <body className="min-h-screen bg-background font-sans antialiased">
        <ErrorPageBrandContext.Provider value>{children}</ErrorPageBrandContext.Provider>
      </body>
    </html>
  )
}
