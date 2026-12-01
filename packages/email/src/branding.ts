import { createContext, createElement, useContext, type ReactNode } from 'react'

/**
 * The workspace's main colour as emails draw it, all hex (mail clients do not
 * read oklch()). Computed in the app from the portal theme; a workspace with
 * no main colour of its own has no palette at all.
 */
export interface EmailPalette {
  /** Button fill and accent bars. */
  primary: string
  /** The words on the button, reading on `primary` at 4.5:1. */
  primaryInk: string
  /** Links, reading on the white email card at 4.5:1. */
  link: string
  /** Button corners in pixels when `buttonShape` is 'rounded'. */
  radiusPx: number
  buttonShape: 'pill' | 'rounded'
}

/**
 * Workspace branding that applies to every email, resolved once per send.
 *
 * `wordmarkUrl` is the portal's horizontal header logo, set when the workspace
 * shows a custom logo in its portal header. When present, the email header
 * shows it instead of the square logo, so emails carry the same brand mark as
 * the portal.
 *
 * The rest is optional, and absent or null means the default look: `palette`
 * colours the buttons, links and accent bars; `logoUrl` is the square logo for
 * templates that pass none; `workspaceName` labels the logo and stands in for
 * it when a brand is set but no logo can show.
 *
 * `paleLogoUrls` lists the logo images too light to read on the white email
 * card (a white wordmark made for a coloured header, say). The header passes
 * over them as it does an SVG logo.
 */
export interface EmailBranding {
  wordmarkUrl: string | null
  logoUrl?: string | null
  workspaceName?: string | null
  palette?: EmailPalette | null
  paleLogoUrls?: readonly string[] | null
  /**
   * The workspace's footer text (plain, line breaks kept), shown above the
   * unsubscribe and preference lines of every email. Absent or blank shows nothing.
   */
  footerText?: string | null
}

const DEFAULT_BRANDING: EmailBranding = { wordmarkUrl: null }

const EmailBrandingContext = createContext<EmailBranding>(DEFAULT_BRANDING)

export function EmailBrandingProvider(props: { value: EmailBranding; children: ReactNode }) {
  return createElement(EmailBrandingContext.Provider, { value: props.value }, props.children)
}

export function useEmailBranding(): EmailBranding {
  return useContext(EmailBrandingContext)
}

const resolver = {
  current: async (): Promise<EmailBranding> => DEFAULT_BRANDING,
}

/** Installed by the workspace process so each send can read the live branding settings. */
export function setEmailBrandingResolver(fn: () => Promise<EmailBranding>): void {
  resolver.current = fn
}

/** Never fails a send over branding: a resolver error falls back to the default look. */
export async function resolveEmailBranding(): Promise<EmailBranding> {
  try {
    return await resolver.current()
  } catch {
    return DEFAULT_BRANDING
  }
}
