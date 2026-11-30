/**
 * Public CSAT-over-email landing page. The emailed links carry
 * `?token=...&rating=N`; the loader only READS (is the token good, is the
 * conversation closed, what is on file) and the page opens with the linked
 * rating selected. The rating is recorded only when the person presses the
 * page's button. Recording on page load would let mail scanners (which open
 * every link in an email, some with scripts running) submit or overwrite a
 * rating. See components/csat/csat-rating-page.tsx for the flow.
 */
import { createFileRoute } from '@tanstack/react-router'
import { z } from 'zod'
import { PortalIntlProvider } from '@/components/portal-intl-provider'
import { CsatRatingPage, type CsatPageView } from '@/components/csat/csat-rating-page'
import { getCsatEmailStateFn } from '@/lib/server/functions/csat-email'
import { getPortalLocaleFn } from '@/lib/server/functions/locale'
import { useWorkspaceSettings } from '@/lib/client/hooks/use-root-context'
import { escapeInlineStyle } from '@/lib/shared/safe-inline-content'

/** The emailed face, 1 to 5, or nothing to preselect. */
function faceFrom(value: unknown): number | undefined {
  const n =
    typeof value === 'number' ? value : typeof value === 'string' && value ? Number(value) : NaN
  return Number.isInteger(n) && n >= 1 && n <= 5 ? n : undefined
}

// The router parses every search value as JSON before this runs, so the
// emailed `rating=4` arrives as the number 4 and a token of digits as a
// number. Neither param may fail validation: a refused search renders the
// error page, and every link in the close and rating-request emails carries a
// rating. A rating that is not a face (out of range, malformed) opens the page
// with nothing selected; a token that is not text reads as missing, which the
// loader shows as its own friendly state.
const searchSchema = z.object({
  token: z
    .unknown()
    .transform((v) =>
      typeof v === 'string'
        ? v
        : typeof v === 'number' && Number.isFinite(v)
          ? String(v)
          : undefined
    )
    .optional(),
  rating: z.unknown().transform(faceFrom).optional(),
})

export const Route = createFileRoute('/csat')({
  validateSearch: searchSchema,
  loaderDeps: ({ search }) => ({ token: search.token }),
  loader: async ({ deps, context }) => {
    const [{ seedAreaMessages }, { generateWorkspaceThemeCSS }] = await Promise.all([
      import('@/lib/shared/i18n'),
      import('@/lib/shared/theme/generator'),
    ])
    const locale = await getPortalLocaleFn()
    const [messages, view] = await Promise.all([
      seedAreaMessages(locale, 'ratingPage'),
      readView(deps.token),
    ])
    const themeStyles = generateWorkspaceThemeCSS(context.settings?.brandingConfig ?? {})
    return { locale, messages, view, themeStyles }
  },
  head: () => ({ meta: [{ name: 'robots', content: 'noindex' }] }),
  component: CsatRoute,
})

async function readView(token: string | undefined): Promise<CsatPageView> {
  if (!token) return { kind: 'missing' }
  const found = await getCsatEmailStateFn({ data: { token } })
  if (found.state === 'ready') {
    return { kind: 'ready', rating: found.rating, comment: found.comment }
  }
  return { kind: found.state }
}

function CsatRoute() {
  const { locale, messages, view, themeStyles } = Route.useLoaderData()
  const { token, rating } = Route.useSearch()
  const settings = useWorkspaceSettings()
  return (
    <PortalIntlProvider locale={locale} messages={messages}>
      {themeStyles && (
        <style dangerouslySetInnerHTML={{ __html: escapeInlineStyle(themeStyles) }} />
      )}
      <CsatRatingPage
        view={view}
        token={token}
        linkedRating={rating}
        workspaceName={settings?.brandingData?.name ?? settings?.name ?? ''}
        logoUrl={settings?.brandingData?.logoUrl ?? null}
      />
    </PortalIntlProvider>
  )
}
