/**
 * What the /csat page loads: its strings, the workspace theme, and the
 * read-only state of the link. In a module of its own because a route's
 * options ride in the entry bundle every page loads, and only this page needs
 * the rest.
 */
import type { ThemeConfig } from '@/lib/shared/theme/types'
import { getCsatEmailStateFn } from '@/lib/server/functions/csat-email'
import { getPortalLocaleFn } from '@/lib/server/functions/locale'
import { seedAreaMessages } from '@/lib/shared/i18n'
import { generateWorkspaceThemeCSS } from '@/lib/shared/theme/generator'
import type { CsatPageView } from './csat-rating-page'

async function readView(token: string | undefined): Promise<CsatPageView> {
  if (!token) return { kind: 'missing' }
  const found = await getCsatEmailStateFn({ data: { token } })
  if (found.state === 'ready') {
    return { kind: 'ready', rating: found.rating, comment: found.comment }
  }
  return { kind: found.state }
}

export async function loadCsatPage(token: string | undefined, brandingConfig: ThemeConfig) {
  const locale = await getPortalLocaleFn()
  const [messages, view] = await Promise.all([
    seedAreaMessages(locale, 'ratingPage'),
    readView(token),
  ])
  return { locale, messages, view, themeStyles: generateWorkspaceThemeCSS(brandingConfig) }
}
