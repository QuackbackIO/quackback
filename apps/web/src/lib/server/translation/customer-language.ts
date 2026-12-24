/**
 * What the inbox and workflows share about translating conversations: when it
 * is on, and which customers' languages it covers.
 */
import { translationModelFor } from '@/lib/server/domains/ai/translate-call'
import type { ChatFeature } from '@/lib/server/domains/ai/models'
import { getLanguageConfig } from '@/lib/server/domains/settings/settings.service'
import { sameLanguage } from '@/lib/shared/content-language'
import { normalizeLocale } from '@/lib/shared/i18n'

/** Whether the Conversations switch is on and the feature has a model. */
export async function conversationsTranslateWith(feature: ChatFeature): Promise<boolean> {
  return translationModelFor(feature) !== null && (await getLanguageConfig()).translateConversations
}

/**
 * Whether the customer's language is a supported one other than the default.
 * Detection names a bare language, so "pt" is "pt-br", and may use its other
 * code, so "no" is "nb".
 */
export function isOtherSupportedLanguage(
  customer: string,
  { defaultLanguage, extra }: { defaultLanguage: string; extra: readonly string[] }
): boolean {
  const language = normalizeLocale(customer) ?? customer
  const is = (other: string) => sameLanguage(language, normalizeLocale(other) ?? other)
  return !is(defaultLanguage) && extra.some(is)
}
