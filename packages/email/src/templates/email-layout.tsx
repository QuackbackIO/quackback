import { Body, Container, Html, Img, Preview, Section, Text } from '@react-email/components'
import { EmailHead } from './email-head'
import { layout, branding, typography, utils, colors, DEFAULT_LOGO_URL } from './shared-styles'
import { useEmailShowPoweredBy } from '../powered-by'
import { useEmailBranding, type EmailBranding } from '../branding'
import { WorkspaceFooterText } from './footer-text'
import { ENGLISH_EMAIL, defineEmailMessages, type EmailLocale } from '../i18n'
import { BrandLink } from './brand'

/** Many mail clients do not show SVG images, so an SVG logo is never sent. */
function isSvgUrl(url: string): boolean {
  return /\.svgz?$/i.test(url.split(/[?#]/)[0])
}

type HeaderMark =
  | { kind: 'wordmark'; src: string }
  | { kind: 'logo'; src: string }
  | { kind: 'name'; name: string }
  | { kind: 'none' }

/**
 * What the email header shows: the portal wordmark, else the square logo,
 * else (when a brand is set, or the logo uploaded is one no client shows or
 * too pale to read on the white card) the workspace name as text, else the
 * default logo. The default is Quackback's, so a workspace that bought branding
 * removal gets its name, or no header, in its place.
 */
function headerMarkOf(
  logoUrl: string | undefined,
  brand: EmailBranding,
  brandingRemoved: boolean
): HeaderMark {
  const { wordmarkUrl, palette, workspaceName } = brand
  const pale = brand.paleLogoUrls ?? []
  const shows = (url: string) => !isSvgUrl(url) && !pale.includes(url)
  if (wordmarkUrl && shows(wordmarkUrl)) return { kind: 'wordmark', src: wordmarkUrl }
  const square = logoUrl ?? brand.logoUrl ?? null
  if (square && shows(square)) return { kind: 'logo', src: square }
  const uploadedButHidden = !!square || !!wordmarkUrl
  if (workspaceName && (palette || uploadedButHidden || brandingRemoved))
    return { kind: 'name', name: workspaceName }
  return brandingRemoved ? { kind: 'none' } : { kind: 'logo', src: DEFAULT_LOGO_URL }
}

const M = defineEmailMessages({
  poweredBy: { id: 'email.layout.poweredBy', defaultMessage: 'Powered by Quackback' },
  reasonAuthor: {
    id: 'email.layout.reasonAuthor',
    defaultMessage: "You're receiving this because you submitted this feedback.",
  },
  reasonFollower: {
    id: 'email.layout.reasonFollower',
    defaultMessage: "You're receiving this because you follow this post.",
  },
  unsubscribePost: {
    id: 'email.layout.unsubscribePost',
    defaultMessage: 'Unsubscribe from this post',
  },
  preferences: {
    id: 'email.layout.preferences',
    defaultMessage: 'Manage notification preferences',
  },
  linkFallback: {
    id: 'email.layout.linkFallback',
    defaultMessage: 'Or copy and paste this link into your browser:',
  },
})

/** The shared footer words, for templates that build their own. */
export const LAYOUT_MESSAGES = M

interface EmailLayoutProps {
  preview: string
  logoUrl?: string
  logoAlt?: string
  children: React.ReactNode
  footer?: React.ReactNode
  /**
   * Override the process-wide Powered-by flag. Capability-free templates
   * (no link, no code, no token) pass false so the footer cannot add an anchor.
   */
  showPoweredBy?: boolean
  /** Language of the email's copy (BCP-47), for screen readers and mail clients. */
  lang?: string
  /** Text direction of the copy; `rtl` lays the email out right to left. */
  dir?: 'ltr' | 'rtl'
  /** The email's locale: its language and direction, and the footer's words. */
  i18n?: EmailLocale
}

/**
 * Shared email layout with proper HTML email best practices:
 * - Wrapper Section with background color (fallback for clients that strip <body> styles)
 * - Centered container via React Email's align="center" (no margin:auto)
 * - Consistent logo, spacing, and footer placement
 */
export function EmailLayout({
  preview,
  logoUrl,
  logoAlt: logoAltProp,
  children,
  footer,
  showPoweredBy: showPoweredByOverride,
  lang: langProp,
  dir: dirProp,
  i18n,
}: EmailLayoutProps) {
  const lang = langProp ?? i18n?.lang
  const dir = dirProp ?? i18n?.dir
  const fromContext = useEmailShowPoweredBy()
  const showPoweredBy = showPoweredByOverride ?? fromContext
  const brand = useEmailBranding()
  const logoAlt = logoAltProp ?? brand.workspaceName ?? (fromContext ? 'Quackback' : '')
  const mark = headerMarkOf(logoUrl, brand, !fromContext)
  return (
    <Html lang={lang ?? 'en'} dir={dir ?? 'ltr'}>
      <EmailHead />
      <Preview>{preview}</Preview>
      <Body style={layout.main}>
        {/* Wrapper Section provides background color for clients that strip <body> styles */}
        <Section style={{ backgroundColor: colors.background }}>
          {/* dir again here: some clients drop the <html> attributes. */}
          <Container style={layout.container} dir={dir}>
            {/* Logo */}
            <Section style={branding.logoContainer}>
              {mark.kind === 'wordmark' ? (
                // The portal's horizontal header logo: fixed height, natural width.
                <Img
                  src={mark.src}
                  alt={logoAlt}
                  height={branding.wordmark.height}
                  style={branding.wordmark.style}
                />
              ) : mark.kind === 'name' ? (
                <Text style={branding.workspaceName}>{mark.name}</Text>
              ) : mark.kind === 'none' ? null : (
                <Img
                  src={mark.src}
                  alt={logoAlt}
                  width={branding.logo.width}
                  height={branding.logo.height}
                  style={branding.logo}
                />
              )}
            </Section>

            {children}

            {/* Footer */}
            {footer}
            {showPoweredBy ? (
              <Text style={typography.footer}>
                <BrandLink href="https://quackback.io" style={{ ...utils.link, fontSize: '13px' }}>
                  {(i18n ?? ENGLISH_EMAIL).t(M.poweredBy)}
                </BrandLink>
              </Text>
            ) : null}
          </Container>
        </Section>
      </Body>
    </Html>
  )
}

/** Standard footer for transactional emails (sign-in, password reset, welcome, invitation) */
export function TransactionalFooter({ children }: { children: React.ReactNode }) {
  return (
    <>
      <WorkspaceFooterText />
      <Text style={typography.footer}>{children}</Text>
    </>
  )
}

/** Why a post's status or comment email reached this reader: they wrote the post, or follow it. */
export function feedbackFooterReason(
  isPostAuthor: boolean,
  i18n: EmailLocale = ENGLISH_EMAIL
): string {
  return i18n.t(isPostAuthor ? M.reasonAuthor : M.reasonFollower)
}

/** Standard footer for notification emails with unsubscribe link */
export function NotificationFooter({
  reason,
  unsubscribeUrl,
  unsubscribeLabel,
  preferencesUrl,
  i18n = ENGLISH_EMAIL,
}: {
  reason: string
  unsubscribeUrl: string
  unsubscribeLabel?: string
  preferencesUrl?: string
  i18n?: EmailLocale
}) {
  return (
    <>
      <WorkspaceFooterText />
      <Text style={typography.footer}>
        {reason}
        <br />
        <BrandLink href={unsubscribeUrl} style={{ ...utils.link, fontSize: '13px' }}>
          {unsubscribeLabel ?? i18n.t(M.unsubscribePost)}
        </BrandLink>
        {preferencesUrl ? (
          <>
            {' · '}
            <BrandLink href={preferencesUrl} style={{ ...utils.link, fontSize: '13px' }}>
              {i18n.t(M.preferences)}
            </BrandLink>
          </>
        ) : null}
      </Text>
    </>
  )
}
