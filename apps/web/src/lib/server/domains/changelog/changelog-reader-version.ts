/**
 * Which language version of a changelog entry a reader gets, for the public
 * reads (portal and widget). The shared reader rule
 * (lib/shared/content-language.ts) picks the entry's own text when it is in
 * the reader's language, else its published version in that language, else
 * its own text. A reader whose language the changelog offers is told when an
 * entry has no version in it; a reader of any other language gets the
 * entry's own text without a notice, as before the changelog had languages.
 */
import { db, and, eq, inArray, changelogEntryTranslations } from '@/lib/server/db'
import type { TiptapContent } from '@/lib/server/db'
import type { ChangelogId } from '@quackback/ids'
import { chooseContentVersion } from '@/lib/shared/content-language'
import { getLanguageConfig } from '@/lib/server/domains/settings/settings.service'
import { changelogOffersLanguage } from './changelog-translations.service'

type ChangelogTranslationRow = typeof changelogEntryTranslations.$inferSelect

/** The reader's page language, and whether the changelog offers it. */
export interface ChangelogReader {
  locale: string
  offered: boolean
}

/** The reader for a page language, or null when none was resolved. */
export async function changelogReaderFor(
  locale: string | null | undefined
): Promise<ChangelogReader | null> {
  if (!locale) return null
  const config = await getLanguageConfig()
  return { locale, offered: changelogOffersLanguage(config, locale) }
}

/**
 * The relational `with` filter for an entry's published version in the
 * reader's language, for a single entry's read.
 */
export function publishedVersionWhere(reader: ChangelogReader) {
  return {
    where: and(
      eq(changelogEntryTranslations.locale, reader.locale),
      eq(changelogEntryTranslations.status, 'published')
    ),
    limit: 1,
  } as const
}

/**
 * The published versions of a page of entries in the reader's language, by
 * entry. No query without a reader whose language is offered, or when every
 * entry is in the reader's language.
 */
export async function publishedVersionsOf(
  entries: readonly { id: ChangelogId; locale: string }[],
  reader: ChangelogReader | null
): Promise<Map<ChangelogId, ChangelogTranslationRow>> {
  if (!reader?.offered) return new Map()
  // An entry already in the reader's language needs no version, so a page
  // read in the language it was written in costs no query.
  const entryIds = entries.filter((e) => e.locale !== reader.locale).map((e) => e.id)
  if (entryIds.length === 0) return new Map()
  const rows = await db
    .select()
    .from(changelogEntryTranslations)
    .where(
      and(
        inArray(changelogEntryTranslations.changelogEntryId, entryIds),
        eq(changelogEntryTranslations.locale, reader.locale),
        eq(changelogEntryTranslations.status, 'published')
      )
    )
  return new Map(rows.map((row) => [row.changelogEntryId as ChangelogId, row]))
}

interface VersionText {
  locale: string
  title: string
  content: string
  contentJson: TiptapContent | null
}

/** The text a reader gets, its language, and whether it fell back. */
export interface ChangelogReaderText {
  title: string
  content: string
  contentJson: TiptapContent | null
  /** The language the text is written in. */
  locale: string
  /**
   * True when the reader's language is offered but the entry has no
   * published version in it, so its own text shows with a notice.
   */
  fellBack: boolean
}

export function readerTextOf(
  own: VersionText,
  version: Omit<VersionText, 'locale'> | null,
  reader: ChangelogReader | null
): ChangelogReaderText {
  if (!reader) return { ...own, fellBack: false }
  const choice = chooseContentVersion(
    own,
    version ? [{ ...version, locale: reader.locale }] : [],
    reader.locale
  )
  const { title, content, contentJson, locale } = choice.version
  return { title, content, contentJson, locale, fellBack: choice.fellBack && reader.offered }
}
