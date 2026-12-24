/** Changing the supported languages, the automatic translations and the glossary. */
import type { Transaction } from '@/lib/server/db'
import { ValidationError } from '@/lib/shared/errors'
import { TierLimitError } from '@/lib/server/errors/tier-limit-error'
import type { SupportedLocale } from '@/lib/shared/i18n'
import {
  glossaryTerms,
  isTermTaken,
  storedGlossary,
  withGlossaryTerm,
  withoutGlossaryTerm,
} from '@/lib/shared/glossary'
import { openHelpCenterLocales } from '@/lib/shared/help-center-url'
import type { LanguagePageLabelsPatch, LanguagesPatch } from '@/lib/shared/languages-settings'
import {
  AUTOMATIC_TRANSLATION_KINDS,
  MAX_GLOSSARY_TERMS,
  type AutomaticTranslationKind,
  type GlossaryTerm,
} from '@/lib/shared/language-settings-view'
import { openLanguagesNow } from '@/lib/server/domains/help-center/help-center-open-languages'
import { heldHelpCenterLocalesIn } from '@/lib/server/domains/plan-limits/plan-limits.locales'
import { assertTranslationCanTurnOn, translationBlockedBy } from './automatic-translations'
import { requireSettings, writeLockedSettings, type SettingsRecord } from './settings.helpers'
import { dropAfterSettingsCommit, runAfterSettingsCommit } from './settings.after-commit'
import {
  automaticTranslationsOf,
  parseHelpCenterConfig,
  supportedLanguagesOf,
  type SupportedLanguages,
} from './settings.languages'
import { updateHelpCenterConfig, updateLanguageConfig } from './settings.service'
import type { HelpCenterLocaleChromeStrings, HelpCenterLocalesConfig } from './settings.types'
import { getTierLimits } from './tier-limits.service'

const SWITCHES = {
  articles: 'translateArticles',
  changelog: 'translateChangelog',
  posts: 'translatePosts',
  conversations: 'translateConversations',
} as const satisfies Record<AutomaticTranslationKind, keyof LanguagesPatch>

/** Change the languages, the switches and the glossary together, in one transaction. */
export async function updateLanguages(
  change: LanguagesPatch | ((current: SupportedLanguages, row: SettingsRecord) => LanguagesPatch)
): Promise<void> {
  let transaction: Transaction | undefined
  try {
    await writeLockedSettings({}, async (tx, row) => {
      transaction = tx as Transaction
      const patch = typeof change === 'function' ? change(supportedLanguagesOf(row), row) : change
      await writeLanguages(transaction, patch)
    })
  } catch (error) {
    if (transaction) dropAfterSettingsCommit(transaction)
    throw error
  }
  if (transaction) runAfterSettingsCommit(transaction)
}

/** Add a language at the end of the list. One already there stays where it is. */
export function addSupportedLanguage(language: SupportedLocale): Promise<void> {
  return updateLanguages(({ extra }) => ({
    extraLanguages: (extra.includes(language) ? extra : [...extra, language]) as SupportedLocale[],
  }))
}

/**
 * Change one glossary term, keeping what others changed meanwhile: in place of
 * the term named `replaces` when it is renamed. Another term's name is refused.
 */
export async function saveGlossaryTerm(
  term: GlossaryTerm,
  replaces?: string,
  changedLanguages?: readonly SupportedLocale[]
): Promise<'saved' | 'repeated' | 'missing'> {
  let result: 'saved' | 'repeated' | 'missing' = 'saved'
  await changeGlossary((terms) => {
    // Check the original under the settings lock. An edit of a term that
    // was removed or renamed must not turn into an addition.
    const current =
      replaces === undefined
        ? undefined
        : terms.find((t) => t.term.toLowerCase() === replaces.toLowerCase())
    if (replaces !== undefined && !current) {
      result = 'missing'
      return undefined
    }
    if (isTermTaken(terms, term, replaces)) {
      result = 'repeated'
      return terms
    }
    // Apply only edits from this dialog to the latest values. Older tabs
    // without a list of changed languages still send a full replacement.
    let next = term
    if (current && changedLanguages) {
      const translations = { ...current.translations }
      for (const language of changedLanguages) {
        const value = term.translations[language]
        if (value === undefined) delete translations[language]
        else translations[language] = value
      }
      next = { term: term.term === replaces ? current.term : term.term, translations }
    }
    const glossary = withGlossaryTerm(terms, next, replaces)
    if (glossary.length > Math.max(terms.length, MAX_GLOSSARY_TERMS)) {
      throw new ValidationError(
        'GLOSSARY_FULL',
        `The glossary holds at most ${MAX_GLOSSARY_TERMS} terms`
      )
    }
    return glossary
  })
  return result
}

export function removeGlossaryTerm(term: string): Promise<void> {
  return changeGlossary((terms) => withoutGlossaryTerm(terms, term))
}

function changeGlossary(
  change: (terms: GlossaryTerm[]) => GlossaryTerm[] | undefined
): Promise<void> {
  return updateLanguages((_, row) => ({
    glossary: change(glossaryTerms(parseHelpCenterConfig(row).autoTranslate)),
  }))
}

/** Remove a language. Its translations are kept, hidden from readers. */
export function removeSupportedLanguage(language: SupportedLocale): Promise<void> {
  return updateLanguages(({ extra }) => ({
    extraLanguages: extra.filter((l) => l !== language) as SupportedLocale[],
  }))
}

/** {@link updateLanguages}, inside a transaction that holds the settings row. */
export async function writeLanguages(tx: Transaction, input: LanguagesPatch): Promise<void> {
  const before = await requireSettings(tx)
  assertNoHiddenSwap(supportedLanguagesOf(before), input)
  const patch = { ...switchesForFirstLanguage(before, input), ...input }

  const language = {
    mainLanguage: patch.defaultLanguage,
    translatePosts: patch.translatePosts,
    translateChangelog: patch.translateChangelog,
    translateConversations: patch.translateConversations,
  }
  if (Object.values(language).some((value) => value !== undefined)) {
    await updateLanguageConfig(language, { executor: tx })
  }

  const { extraLanguages, pageLabels, translateArticles, glossary } = patch
  if (!extraLanguages && !pageLabels && translateArticles === undefined && !glossary) return
  if (translateArticles && !automaticTranslationsOf(before).articles) {
    assertTranslationCanTurnOn('articles', before.cloud ?? null)
  }
  // Read again: a new default language moves the help center's languages.
  const row = await requireSettings(tx)
  await updateHelpCenterConfig(
    {
      ...(extraLanguages || pageLabels
        ? { locales: await nextLocales(tx, row, { extraLanguages, pageLabels }) }
        : {}),
      autoTranslate: {
        ...(translateArticles !== undefined ? { enabled: translateArticles } : {}),
        ...(glossary ? storedGlossary(glossary) : {}),
      },
    },
    { executor: tx }
  )
}

/**
 * Making an extra language the default one makes the old default an extra
 * one. A list of extra languages written against the old default would
 * silently drop it, so the two are separate changes.
 */
function assertNoHiddenSwap(before: SupportedLanguages, patch: LanguagesPatch): void {
  const next = patch.defaultLanguage
  if (!next || !patch.extraLanguages) return
  if (next === before.defaultLanguage || !before.extra.includes(next)) return
  throw new ValidationError(
    'DEFAULT_LANGUAGE_SWAP_WITH_EXTRAS',
    `Making ${next} the default language makes ${before.defaultLanguage} an extra language. Change the default language on its own, then change the extra languages`
  )
}

/**
 * The first language added turns on every automatic translation that can run,
 * unless one is on already. A patch that names one of them decides it.
 */
export function switchesForFirstLanguage(
  row: SettingsRecord,
  patch: LanguagesPatch
): LanguagesPatch {
  return patch.extraLanguages?.length ? firstLanguageSwitches(row) : {}
}

/** Include these automatic changes when computing the languages revision. */
export function firstLanguageSwitches(row: SettingsRecord): LanguagesPatch {
  if (
    supportedLanguagesOf(row).extra.length ||
    Object.values(automaticTranslationsOf(row)).includes(true)
  )
    return {}
  const available = AUTOMATIC_TRANSLATION_KINDS.filter(
    (kind) => translationBlockedBy(kind, row.cloud ?? null) === null
  )
  return Object.fromEntries(available.map((kind) => [SWITCHES[kind], true]))
}

/** A language's words after a change: the ones it leaves out stay. */
const changedWords = (
  stored: HelpCenterLocaleChromeStrings | undefined,
  change: LanguagePageLabelsPatch
): HelpCenterLocaleChromeStrings => ({
  homepageTitle: change.homepageTitle ?? stored?.homepageTitle ?? '',
  homepageDescription: change.homepageDescription ?? stored?.homepageDescription ?? '',
  searchPlaceholder: change.searchPlaceholder ?? stored?.searchPlaceholder ?? '',
})

/** The help center's languages after a change, checked against the plan. */
async function nextLocales(
  tx: Transaction,
  row: SettingsRecord,
  patch: Pick<LanguagesPatch, 'extraLanguages' | 'pageLabels'>
): Promise<HelpCenterLocalesConfig> {
  const { locales } = parseHelpCenterConfig(row)
  const pageLabels = patch.pageLabels ?? []
  const extra: string[] = patch.extraLanguages ?? locales.additional
  if (new Set(extra).size !== extra.length)
    throw new ValidationError('HC_LOCALE_DUPLICATE', 'Each extra language can be listed once')
  if (extra.includes(locales.default))
    throw new ValidationError(
      'HC_LOCALE_IS_DEFAULT',
      'The default language is always on; it cannot also be an extra language'
    )
  const unlisted = pageLabels.find((labels) => !extra.includes(labels.language))
  if (unlisted)
    throw new ValidationError(
      'HC_LOCALE_NOT_ENABLED',
      `Page labels name ${unlisted.language}, which is not an extra language`
    )

  const added = extra.some((language) => !locales.additional.includes(language))
  const cap = (await getTierLimits(new Date(), tx)).maxHelpCenterLocales
  // The default language counts toward the plan's language cap.
  if (cap !== null && added && 1 + extra.length > cap)
    throw new TierLimitError({
      limit: 'maxHelpCenterLocales',
      code: 'HC_LOCALE_LIMIT',
      current: 1 + locales.additional.length,
      max: cap,
      message: `You've reached your plan's language limit (${cap}). Upgrade to add more.`,
    })
  assertHeldLanguagesKept(row, locales, { extra, pageLabels, cap })

  const open = locales.open ?? (added ? openHelpCenterLocales(locales) : undefined)
  return {
    default: locales.default,
    additional: extra,
    ...(open ? { open: await openLanguagesNow(tx, { additional: extra, open }) } : {}),
    chrome: {
      ...locales.chrome,
      ...Object.fromEntries(
        pageLabels.map((labels) => [
          labels.language,
          changedWords(locales.chrome[labels.language], labels),
        ])
      ),
    },
  }
}

/**
 * After the grace, the languages the plan holds keep their words. The order
 * they were added in decides which are held, so it stays put while any are.
 */
function assertHeldLanguagesKept(
  row: SettingsRecord,
  locales: HelpCenterLocalesConfig,
  next: { extra: string[]; pageLabels: LanguagePageLabelsPatch[]; cap: number | null }
): void {
  const held = heldHelpCenterLocalesIn({
    planLimitsState: row.planLimitsState,
    additional: locales.additional,
    cap: next.cap,
    now: new Date(),
  })
  if (held.length === 0) return
  const edited = next.pageLabels.find(
    (labels) =>
      held.includes(labels.language) &&
      JSON.stringify(wordsOf(locales.chrome[labels.language])) !==
        JSON.stringify(wordsOf(changedWords(locales.chrome[labels.language], labels)))
  )
  if (edited)
    throw new ValidationError(
      'HC_LOCALE_HELD',
      `${edited.language} is past the plan's language limit; its page labels cannot change`
    )
  const kept = locales.additional.filter((locale) => next.extra.includes(locale))
  const reordered = next.extra
    .filter((locale) => locales.additional.includes(locale))
    .some((locale, index) => locale !== kept[index])
  if (reordered)
    throw new ValidationError(
      'HC_LOCALE_HELD',
      'While the plan holds languages, the extra languages keep the order they were added in'
    )
}

const wordsOf = (chrome: HelpCenterLocaleChromeStrings | undefined): string[] => [
  chrome?.homepageTitle ?? '',
  chrome?.homepageDescription ?? '',
  chrome?.searchPlaceholder ?? '',
]
