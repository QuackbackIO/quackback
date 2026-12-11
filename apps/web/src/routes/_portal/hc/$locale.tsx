import { createFileRoute, notFound, Outlet, redirect } from '@tanstack/react-router'
import { SUPPORTED_LOCALES } from '@/lib/shared/i18n'
import {
  closestOfferedLocale,
  localizedHcPath,
  openHelpCenterLocales,
} from '@/lib/shared/help-center-url'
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
 * language, so old links keep working. One on the list whose pages are not
 * open yet does so for now only. Unknown locales 404.
 */
export const Route = createFileRoute('/_portal/hc/$locale')({
  beforeLoad: ({ context, params, location }) => {
    const { settings } = context
    const helpCenterConfig = settings?.helpCenterConfig as HelpCenterConfig | undefined
    const open = openHelpCenterLocales(helpCenterConfig?.locales)
    const defaultLocale = helpCenterConfig?.locales?.default ?? 'en'
    if (params.locale === defaultLocale || open.includes(params.locale)) return
    if (!(SUPPORTED_LOCALES as readonly string[]).includes(params.locale)) throw notFound()
    const target = closestOfferedLocale(params.locale, [defaultLocale, ...open]) ?? defaultLocale
    // The rest of the address as it arrived, still percent-encoded: the
    // decoded pathname cannot go into a Location header as it is.
    const rest = location.href
      .replace(/[?#].*$/, '')
      .replace(/^\/hc\/[^/]*/, '')
      .replace(/\/$/, '')
    const listed = helpCenterConfig?.locales?.additional.includes(params.locale)
    throw redirect({
      href: `${localizedHcPath(target, `/hc${rest}`, defaultLocale)}${location.searchStr}`,
      ...(listed
        ? { statusCode: 302, headers: { 'Cache-Control': 'no-store' } }
        : { statusCode: 301, headers: { 'Cache-Control': LANGUAGE_REDIRECT_CACHE_CONTROL } }),
    })
  },
  component: () => <Outlet />,
})
