/// <reference types="vite/client" />
import { Component, Suspense, useEffect, type ReactNode } from 'react'
import type { Role } from '@/lib/shared/roles'
import type { QueryClient } from '@tanstack/react-query'
import { DirectionProvider } from '@base-ui/react/direction-provider'
import {
  Outlet,
  createRootRouteWithContext,
  redirect,
  rootRouteId,
  useRouter,
  useRouterState,
} from '@tanstack/react-router'
import { isAdmin } from '@/lib/shared/roles'
import appCss from '../globals.css?url'
import { getBootstrapData, type BootstrapData } from '@/lib/server/functions/bootstrap'
import { createRouteContextMemo } from '@/lib/client/route-context-memo'
import { lazyOptional } from '@/lib/client/lazy-with-preload'
import type { WorkspaceSettings } from '@/lib/shared/types/settings'
import { ThemeProvider } from '@/components/theme-provider'
import {
  documentThemeProviderProps,
  resolveDocumentTheme,
  SYSTEM_THEME_SCRIPT,
} from '@/lib/shared/theme'
import { MinimalDocument } from '@/components/shared/minimal-document'
import { CSP_NONCE_META_PROPERTY } from '@/lib/shared/csp-nonce'
import { DefaultErrorPage } from '@/components/shared/error-page'
import { DocumentHead, DocumentScripts } from '@/components/shared/document-head'
import { OttHandler } from '@/components/shared/ott-handler'
import { VisitorBeacon } from '@/components/shared/visitor-beacon'
import { ProductAnalytics } from '@/components/shared/product-analytics'
import { documentLocale, htmlLangDir } from '@/lib/shared/document-locale'
import { ErrorPageBrandContext } from '@/components/shared/error-page-brand-context'
import { DocumentLocaleContext } from '@/components/shared/document-locale-context'
import { normalizeLocale, DEFAULT_LOCALE, type SupportedLocale } from '@/lib/shared/i18n'
import { hcPathLocale } from '@/lib/shared/help-center-url'
import { useWorkspaceSettings } from '@/lib/client/hooks/use-root-context'
import { rssAlternateLink } from '@/lib/shared/rss-alternate'
import { isStatusFeedReadable } from '@/lib/shared/status-settings'
import { pageIconHref } from '@/lib/shared/workspace-icon'

// The toast renderer is its own chunk: the root module ships with every
// document (the embedded widget included), and a toast fired before it mounts
// is replayed to it once it subscribes. It loads on every page, so a chunk that
// fails to load must cost the toasts, not the page.
const Toaster = lazyOptional(() => import('@/components/ui/sonner'), 'Toaster')

export interface RouterContext {
  queryClient: QueryClient
  baseUrl?: string
  session?: BootstrapData['session']
  settings?: WorkspaceSettings | null
  userRole?: Role | null
  themeCookie?: BootstrapData['themeCookie']
  prefersColorScheme?: BootstrapData['prefersColorScheme']
  managedFieldPaths?: string[]
  registeredAuthProviders?: string[]
  personLocale?: SupportedLocale
  visitorLocale?: SupportedLocale
  chosenLocale?: SupportedLocale
  updateBannerDismissedVersion?: BootstrapData['updateBannerDismissedVersion']
  billingEnabled?: boolean
  cloudEnabled?: boolean
  brandingRemoved?: boolean
  sectionDomainsCloud?: boolean
  githubStarPrompt?: boolean
  updateCheck?: boolean
  postTranslationLanguages?: string[]
  productAnalytics?: BootstrapData['productAnalytics']
}

// Paths that are allowed before onboarding is complete
const ONBOARDING_EXEMPT_PATHS = [
  '/onboarding',
  '/auth/',
  '/admin/login',
  '/admin/signup',
  '/api/',
  '/complete-signup/',
  '/oauth/',
  '/.well-known/',
  '/widget',
  '/e2e/',
]

export function isOnboardingExempt(pathname: string): boolean {
  return ONBOARDING_EXEMPT_PATHS.some((path) => pathname.startsWith(path))
}

// The settings arrive already redacted: getBootstrapData scrubs them on the
// server, since its response also answers client-side navigations.
async function loadRootContext() {
  const { settings, ...bootstrap } = await getBootstrapData()
  return { ...bootstrap, settings }
}

type RootContext = Awaited<ReturnType<typeof loadRootContext>>

/**
 * The root context is the same for every page until the viewer or the
 * workspace changes, so navigations and preloads share one bootstrap call
 * (see route-context-memo.ts for what expires it).
 */
const rootContext = createRouteContextMemo<RootContext>()

/** The title and description of a page that sets none of its own. */
function documentMeta(context: RootContext | undefined) {
  if (context?.brandingRemoved) return [{ title: context.settings?.name ?? '' }]
  return [
    { title: 'Quackback' },
    { name: 'description', content: 'Open-source customer feedback platform' },
  ]
}

export const Route = createRootRouteWithContext<RouterContext>()({
  beforeLoad: async ({ location }) => {
    const context = await rootContext.get(loadRootContext)
    const { session, userRole, onboarding } = context

    if (!isOnboardingExempt(location.pathname)) {
      if (!onboarding.complete) {
        throw redirect({ to: '/onboarding' })
      }
      // A provisioned workspace can look complete while the owner has not
      // chosen a name, URL, or goal. Visitors stay on the portal; only a
      // signed-in admin is sent into the wizard.
      if (session?.user && isAdmin(userRole) && onboarding.needsSetupWizard) {
        throw redirect({ to: '/onboarding' })
      }
    }

    return context
  },
  head: ({ matches }) => ({
    meta: [
      ...documentMeta(matches[0]?.context as RootContext | undefined),
      {
        charSet: 'utf-8',
      },
      {
        name: 'viewport',
        content: 'width=device-width, initial-scale=1, viewport-fit=cover',
      },
      {
        property: 'og:type',
        content: 'website',
      },
      {
        name: 'twitter:card',
        content: 'summary',
      },
    ],
    links: [
      {
        rel: 'stylesheet',
        href: appCss,
      },
      {
        rel: 'icon',
        href: pageIconHref(
          matches[matches.length - 1]?.pathname ?? '/',
          (matches[0]?.context as RootContext | undefined)?.settings,
          (matches[0]?.context as RootContext | undefined)?.brandingRemoved
        ),
      },
      rssAlternateLink(
        matches.map((match) => match.routeId),
        {
          statusFeedReadable: isStatusFeedReadable(
            (matches[0]?.context as RootContext | undefined)?.settings
          ),
        }
      ),
    ],
  }),
  component: RootComponent,
  errorComponent: ({ error, reset }) => (
    <SafeRootDocument>
      <DefaultErrorPage error={error} reset={reset} />
    </SafeRootDocument>
  ),
})

function RootComponent() {
  return (
    <RootDocument>
      <OttHandler />
      <VisitorBeacon />
      <ProductAnalytics />
      <Outlet />
    </RootDocument>
  )
}

/**
 * Wraps RootDocument with a fallback for when route context is unavailable
 * (e.g. when the error occurred during beforeLoad).
 */
class SafeRootDocument extends Component<{ children: ReactNode }, { hasError: boolean }> {
  state = { hasError: false }

  static getDerivedStateFromError() {
    return { hasError: true }
  }

  render() {
    if (this.state.hasError) {
      return <MinimalDocument>{this.props.children}</MinimalDocument>
    }
    return <RootDocument>{this.props.children}</RootDocument>
  }
}

// Non-portal routes that should never have a forced theme. `/auth/*`
// is intentionally treated as portal-adjacent — its login / signup /
// reset pages match the public portal's branding so visitors don't
// feel like they crossed into a different product.
const NON_PORTAL_PREFIXES = ['/admin', '/onboarding', '/api', '/complete-signup']

/**
 * The first navigation after hydration reuses the context this document was
 * rendered with instead of asking the server again. Read once, when the
 * document mounts: the memo keeps only the first answer it is given. An error
 * page rendered because the bootstrap failed has none to reuse.
 */
function useSeedRootContext() {
  const router = useRouter()
  useEffect(() => {
    const root = router.state.matches.find((match) => match.routeId === rootRouteId)
    if (!root) return
    const { queryClient: _queryClient, ...rendered } = root.context as RouterContext &
      Partial<RootContext>
    if (rendered.onboarding) rootContext.seed(rendered as RootContext)
  }, [router])
}

function RootDocument({ children }: Readonly<{ children: ReactNode }>) {
  // Every read below is selected: the context and the location are new after
  // every navigation, and the document changes only when what it shows does.
  const settings = useWorkspaceSettings()
  const themeCookie = Route.useRouteContext({ select: (context) => context.themeCookie })
  const prefersColorScheme = Route.useRouteContext({
    select: (context) => context.prefersColorScheme,
  })
  const personLocale = Route.useRouteContext({
    select: (context) => context.personLocale,
  })
  const visitorLocale = Route.useRouteContext({ select: (context) => context.visitorLocale })
  // On a portal section's own hostname, the page `/` shows there; the
  // browser router reads it off the document (section-home-rewrite.ts).
  const sectionHome = Route.useRouteContext({
    select: (context) => context.sectionHome ?? null,
  })
  useSeedRootContext()
  // Portal routes can force a specific theme (light/dark) via branding config.
  // Admin and other non-portal routes always respect the user's preference.
  const isPortalRoute = useRouterState({
    select: (s) => !NON_PORTAL_PREFIXES.some((prefix) => s.location.pathname.startsWith(prefix)),
  })
  const errorPageBrand = Route.useRouteContext({
    select: (context) =>
      (isPortalRoute || context.brandingRemoved ? context.settings?.brandingData : undefined) ??
      // With no brand to show, an unreadable workspace (the bootstrap failed)
      // counts as having bought branding removal.
      (context.brandingRemoved === true || context.cloudEnabled === undefined),
  })
  const isWidgetRoute = useRouterState({
    select: (s) => s.matches.some((m) => m.routeId === '/widget'),
  })
  // The widget honors a `?locale=` override (its SDK appends it); read it so the
  // iframe document advertises the widget's actual language, not just the
  // Accept-Language one. Only the widget route reads this param.
  const widgetLocaleParam = useRouterState({
    select: (s) => (s.location.search as { locale?: string }).locale,
  })
  // The widget and portal both honor a `?theme=` override (the admin settings
  // previews append it): forced for that document only, never persisted to the
  // cookie.
  const themeParam = useRouterState({
    select: (s) => (s.location.search as { theme?: string }).theme,
  })

  const themeMode = settings?.brandingConfig?.themeMode ?? 'user'
  const searchForcedTheme =
    (isWidgetRoute || isPortalRoute) && (themeParam === 'light' || themeParam === 'dark')
      ? themeParam
      : undefined
  const forcedTheme =
    searchForcedTheme ?? (isPortalRoute && themeMode !== 'user' ? themeMode : undefined)

  const themeProviderProps = documentThemeProviderProps({ forcedTheme, themeCookie })
  // What this document shows first: the forced theme, else the visitor's own.
  const defaultTheme = forcedTheme ?? themeProviderProps.defaultTheme

  // ...but that script sits in <body>, after content that may paint first, so
  // when the theme is known we also commit the class and color-scheme on the
  // SSR <html>, or dark users get a white flash. `system` is resolved
  // from the Sec-CH-Prefers-Color-Scheme hint when the browser sent it; when
  // it did not, SYSTEM_THEME_SCRIPT resolves it at the top of <head>, before
  // any of the body can paint.
  const { className: themeClass, colorScheme } = resolveDocumentTheme(
    defaultTheme,
    prefersColorScheme
  )

  // Advertise the rendered language on the document during SSR so non-English
  // visitors don't get an English `<html lang>` (and so RTL locales aren't laid
  // out LTR until hydration). Decided from the matched route IDs so only
  // actually-localized routes are tagged; see documentLocale. On the widget a
  // valid `?locale=` override wins, matching what the widget itself renders.
  const widgetOverride =
    isWidgetRoute && widgetLocaleParam ? normalizeLocale(widgetLocaleParam) : null
  // A help center page in a language advertises that language.
  const hcLocale = useRouterState({ select: (s) => hcPathLocale(s.location.pathname) })
  const requestLocale = isPortalRoute ? (visitorLocale ?? personLocale) : personLocale
  const resolvedLocale = widgetOverride ?? hcLocale ?? requestLocale ?? DEFAULT_LOCALE
  const locale = useRouterState({
    select: (s) =>
      documentLocale(
        s.matches.map((m) => m.routeId),
        resolvedLocale
      ),
  })
  const { lang, dir } = htmlLangDir(locale)
  const nonce = useRouter().options.ssr?.nonce

  // suppressHydrationWarning stays: the inline theme scripts set the class on
  // <html> before React hydrates, and for `system` without the client hint
  // (a first visit, Firefox/Safari) the server can't know the OS preference,
  // so the SSR markup and the hydrated DOM differ by design. This silences
  // that one expected mismatch (one element, one level).
  return (
    <html
      lang={lang}
      dir={dir}
      data-section-home={sectionHome ?? undefined}
      className={themeClass}
      style={{ colorScheme }}
      suppressHydrationWarning
    >
      <head>
        {/* The framework reads the nonce back from this tag when it hydrates,
            so the scripts it adds later carry the document's nonce too. */}
        {nonce && <meta property={CSP_NONCE_META_PROPERTY} content={nonce} />}
        {!themeClass && (
          <script nonce={nonce} dangerouslySetInnerHTML={{ __html: SYSTEM_THEME_SCRIPT }} />
        )}
        <DocumentHead />
      </head>
      <body className="min-h-screen bg-background font-sans antialiased">
        <ThemeProvider
          attribute="class"
          {...themeProviderProps}
          nonce={nonce}
          disableTransitionOnChange
          // Never write the shared theme cookie from a forced-theme document:
          // the widget iframe and the same-origin portal preview iframe would
          // otherwise flip the admin's own theme.
          syncCookie={!isWidgetRoute && !searchForcedTheme}
        >
          {/* Menus, tabs, sliders and popovers read the page's direction from
              here: their arrow keys and logical sides follow what the reader
              sees, not the DOM order. */}
          <DirectionProvider direction={dir}>
            <DocumentLocaleContext.Provider value={locale}>
              <ErrorPageBrandContext.Provider value={errorPageBrand}>
                {children}
              </ErrorPageBrandContext.Provider>
            </DocumentLocaleContext.Provider>
          </DirectionProvider>
          <Suspense fallback={null}>
            <Toaster locale={locale} />
          </Suspense>
        </ThemeProvider>
        <DocumentScripts />
      </body>
    </html>
  )
}
