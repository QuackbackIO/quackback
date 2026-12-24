/**
 * The short texts a workspace writes for its customers in settings (the help
 * center's homepage, the messenger's greetings), which have a version in each
 * supported language.
 */

/** One group of texts in one language, by field. */
export type SettingsTexts = Record<string, string>

/** The most characters each field holds. */
export const HELP_CENTER_TEXT_LIMITS = {
  homepageTitle: 200,
  homepageDescription: 500,
  searchPlaceholder: 200,
} as const

export const MESSENGER_TEXT_LIMITS = {
  welcomeMessage: 500,
  offlineMessage: 500,
} as const

/** The languages a group of texts is written in, and what can be done in them. */
export interface TextLanguages {
  defaultLanguage: string
  /** The other languages: the supported ones, in the order they were added, then any other with texts. */
  extra: string[]
  /** Extra languages past the plan's limit, whose texts are read-only. */
  held: string[]
  /** An AI model (and, where it counts, the plan) can draft a translation. */
  canTranslate: boolean
}

/** What asking AI for a draft gave. */
export type TextDraft =
  | { kind: 'draft'; texts: SettingsTexts }
  /** The AI allowance is used up. */
  | { kind: 'paused' }
  | { kind: 'failed' }

/** True when at least one of the texts says something. */
export function hasText(texts: Readonly<Record<string, string | undefined>> | undefined): boolean {
  return Object.values(texts ?? {}).some((text) => !!text?.trim())
}
