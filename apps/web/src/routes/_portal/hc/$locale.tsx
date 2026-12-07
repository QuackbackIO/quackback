import { createFileRoute, notFound, Outlet, redirect } from '@tanstack/react-router'
import { SUPPORTED_LOCALES } from '@/lib/shared/i18n'
import { localizedHcPath } from '@/lib/shared/help-center-url'
import type { HelpCenterConfig } from '@/lib/shared/types/settings'

/**
 * Locale-prefixed /hc subtree: `/hc/{locale}/...`.
 * Article and collection URLs always include the locale, including the
 * default (`/hc/en/articles/...`). A language the help center does not offer,
 * such as the main language before it changed, opens the same page in the
 * main language, so old links keep working. Unknown locales 404.
 */
export const Route = createFileRoute('/_portal/hc/$locale')({
  beforeLoad: ({ context, params, location }) => {
    const { settings } = context
    const helpCenterConfig = settings?.helpCenterConfig as HelpCenterConfig | undefined
    const additional = helpCenterConfig?.locales?.additional ?? []
    const defaultLocale = helpCenterConfig?.locales?.default ?? 'en'
    if (params.locale === defaultLocale || additional.includes(params.locale)) return
    if (!(SUPPORTED_LOCALES as readonly string[]).includes(params.locale)) throw notFound()
    const rest = location.pathname.slice(`/hc/${params.locale}`.length).replace(/\/$/, '')
    throw redirect({
      href: `${localizedHcPath(defaultLocale, `/hc${rest}`, defaultLocale)}${location.searchStr}`,
      statusCode: 301,
    })
  },
  component: () => <Outlet />,
})
