/**
 * What the /csat page loads: its strings, the workspace theme, and the
 * read-only state of the link. In a module of its own because a route's
 * options ride in the entry bundle every page loads, and only this page needs
 * the rest.
 */
import type { ThemeConfig } from '@/lib/shared/theme/types'
import { getCsatEmailStateFn } from '@/lib/server/functions/csat-email'
import { getPortalLocaleFn } from '@/lib/server/functions/locale'
import { loadWidgetMessages, seedAreaMessages } from '@/lib/shared/i18n'
import { generateWorkspaceThemeCSS } from '@/lib/shared/theme/generator'
import type { CsatPageView } from './csat-rating-page'

const RATING_WORD_PREFIX = 'widget.csat.rating.'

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
  const [pageMessages, widgetMessages, view] = await Promise.all([
    seedAreaMessages(locale, 'ratingPage'),
    loadWidgetMessages(locale),
    readView(token),
  ])
  // The rating words are the Messenger's own (CSAT_RATING_MESSAGES), so the
  // page and the widget can never name a face differently.
  const messages = { ...pageMessages }
  for (const [key, value] of Object.entries(widgetMessages)) {
    if (key.startsWith(RATING_WORD_PREFIX)) messages[key] = value
  }
  return { locale, messages, view, themeStyles: generateWorkspaceThemeCSS(brandingConfig) }
}
