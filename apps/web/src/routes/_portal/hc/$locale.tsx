import { createFileRoute, notFound, Outlet, redirect } from '@tanstack/react-router'
import { SUPPORTED_LOCALES } from '@/lib/shared/i18n'
import { closestOfferedLocale, localizedHcPath } from '@/lib/shared/help-center-url'
import type { HelpCenterConfig } from '@/lib/shared/types/settings'

/**
 * How long a browser or shared cache may keep the redirect for a language the
 * help center does not offer. Kept short: once the admin adds that language,
 * its own pages should open again.
 */
const LANGUAGE_REDIRECT_CACHE_CONTROL = 'public, max-age=300'

/**
 * Locale-prefixed /hc subtree: `/hc/{locale}/...`.
 * Article and collection URLs always include the locale, including the
 * default (`/hc/en/articles/...`). A language the help center does not offer,
 * such as the main language before it changed, opens the same page in another
 * regional form of that language when one is offered, else in the main
 * language, so old links keep working. Unknown locales 404.
 */
export const Route = createFileRoute('/_portal/hc/$locale')({
  beforeLoad: ({ context, params, location }) => {
    const { settings } = context
    const helpCenterConfig = settings?.helpCenterConfig as HelpCenterConfig | undefined
    const additional = helpCenterConfig?.locales?.additional ?? []
    const defaultLocale = helpCenterConfig?.locales?.default ?? 'en'
    if (params.locale === defaultLocale || additional.includes(params.locale)) return
    if (!(SUPPORTED_LOCALES as readonly string[]).includes(params.locale)) throw notFound()
    const target =
      closestOfferedLocale(params.locale, [defaultLocale, ...additional]) ?? defaultLocale
    // The rest of the address as it arrived, still percent-encoded: the
    // decoded pathname cannot go into a Location header as it is.
    const encodedPath = location.href.replace(/[?#].*$/, '')
    const rest = encodedPath.slice(`/hc/${params.locale}`.length).replace(/\/$/, '')
    throw redirect({
      href: `${localizedHcPath(target, `/hc${rest}`, defaultLocale)}${location.searchStr}`,
      statusCode: 301,
      headers: { 'Cache-Control': LANGUAGE_REDIRECT_CACHE_CONTROL },
    })
  },
  component: () => <Outlet />,
})
