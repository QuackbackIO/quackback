import type { z } from 'zod'
import { db } from '@/lib/server/db'
import { NotFoundError, ValidationError } from '@/lib/shared/errors'
import {
  getTextLanguages,
  draftSettingsTexts,
  type SettingsTextArea,
} from '../settings/settings-text-drafts'
import { previewHelpCenterMainLanguage } from '../help-center/help-center-main-language.service'
import { supportedLanguagesOf } from '../settings/settings.languages'
import { readSettingsRow } from '../settings/settings.helpers'
import { widgetReview } from '../settings/widget-review'
import { updateWidgetConfig } from '../settings/settings.widget'
import { getBoardBySlug } from '../boards/board.service'
import { validatedQuery } from './query'
import { languagePreview, type helpDraft, type widgetChange } from './localization-contract'

export { getLanguageSettingsView as languageSummary } from '../settings/language-settings-view'

export async function previewDefaultLanguage(url: URL) {
  const { language: to } = validatedQuery(url, languagePreview)
  const { defaultLanguage: from, extra } = supportedLanguagesOf(await readSettingsRow('fresh'))
  const change = { from, to, toIsExtraLanguage: extra.includes(to) }
  return { ...change, ...(await previewHelpCenterMainLanguage(db, change)) }
}
export const helpLanguages = () => getTextLanguages('help_center')
export const messengerLanguages = () => getTextLanguages('messenger')

type Draft = z.infer<typeof helpDraft>
async function translate({ language, texts }: Draft, area: SettingsTextArea) {
  const given = Object.entries(texts).filter(
    (entry): entry is [string, string] => entry[1] !== undefined
  )
  return draftSettingsTexts({ area, language, texts: Object.fromEntries(given) })
}
export const translateHelp = (input: Draft) => translate(input, 'help_center')
export const translateMessenger = (input: Draft) => translate(input, 'messenger')

export async function getWidget() {
  return widgetReview(await readSettingsRow('fresh'))
}
export async function changeWidget(input: z.infer<typeof widgetChange>) {
  const { revision, ...patch } = input
  if (patch.defaultBoard) {
    try {
      await getBoardBySlug(patch.defaultBoard)
    } catch (e) {
      if (e instanceof NotFoundError)
        throw new ValidationError(
          'INVALID_BOARD',
          'Supply a current board slug or an empty string to clear it.'
        )
      throw e
    }
  }
  await updateWidgetConfig(patch, { expectedRevision: revision })
  return getWidget()
}
