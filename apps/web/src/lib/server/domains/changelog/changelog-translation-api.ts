/**
 * Changelog entries' other languages for the REST API and MCP: the same
 * service functions as the editor, with Markdown in and out.
 */
import type { ChangelogId, PrincipalId } from '@quackback/ids'
import { ValidationError } from '@/lib/shared/errors'
import { SUPPORTED_LOCALES } from '@/lib/shared/i18n'
import { contentJsonToMarkdown } from '@/lib/server/markdown-tiptap'
import {
  db,
  eq,
  inArray,
  changelogEntries,
  changelogEntryTranslations,
  type TiptapContent,
} from '@/lib/server/db'
import { NotFoundError } from '@/lib/shared/errors'
import { getSupportedLanguages } from '@/lib/server/domains/settings/supported-languages'
import {
  changelogOffersLanguage,
  deleteChangelogTranslation,
  getChangelogSource,
  getChangelogTranslation,
  markChangelogTranslationCurrent,
  setChangelogTranslationStatus,
  upsertChangelogTranslation,
  type ChangelogTranslation,
} from './changelog-translations.service'
import {
  translateChangelogEntry,
  type ChangelogTranslateOutcome,
} from './changelog-translate.service'

/** A product language, or a 400. */
export function parseChangelogLocale(raw: string): string {
  const locale = raw.toLowerCase()
  if (!(SUPPORTED_LOCALES as readonly string[]).includes(locale)) {
    throw new ValidationError('UNSUPPORTED_LOCALE', `"${raw}" is not a supported language`)
  }
  return locale
}

/** One language of an entry, as the API lists it. */
export interface ChangelogTranslationSummary {
  locale: string
  status: 'draft' | 'published'
  title: string
  updatedAt: string
  /** The entry's title or body changed after this version was made. */
  needsUpdate: boolean
}

/** One language of an entry with its text, as the API reads and writes it. */
export interface ChangelogTranslationDetail extends ChangelogTranslationSummary {
  /** Markdown. */
  content: string
  /** The checks on an AI draft; null for a version a person wrote. */
  check: { ok: boolean; problems: { code: string; detail?: string }[] } | null
}

function summaryOf(row: ChangelogTranslation, revision: number): ChangelogTranslationSummary {
  return {
    locale: row.locale,
    status: row.status,
    title: row.title,
    updatedAt: row.updatedAt.toISOString(),
    needsUpdate: row.sourceRevision < revision,
  }
}

function detailOf(row: ChangelogTranslation, revision: number): ChangelogTranslationDetail {
  return {
    ...summaryOf(row, revision),
    content: contentJsonToMarkdown(row.contentJson ?? null, row.content),
    check: row.checkResult ?? null,
  }
}

async function revisionOf(id: ChangelogId): Promise<number> {
  const source = await getChangelogSource(id)
  if (!source) {
    throw new NotFoundError('CHANGELOG_NOT_FOUND', `Changelog entry with ID ${id} not found`)
  }
  return source.revision
}

async function requireVersion(id: ChangelogId, locale: string): Promise<ChangelogTranslation> {
  const row = await getChangelogTranslation(id, locale)
  if (!row) {
    throw new NotFoundError(
      'CHANGELOG_TRANSLATION_NOT_FOUND',
      `This entry has no version in ${locale}`
    )
  }
  return row
}

/** Every version an entry has, by language. */
export async function listChangelogTranslationSummaries(
  id: ChangelogId
): Promise<ChangelogTranslationSummary[]> {
  return (await changelogTranslationSummariesFor([id])).get(id) ?? []
}

/**
 * The versions of several entries in one query, by entry, each with whether
 * it is behind its entry's text.
 */
export async function changelogTranslationSummariesFor(
  ids: readonly ChangelogId[]
): Promise<Map<ChangelogId, ChangelogTranslationSummary[]>> {
  const result = new Map<ChangelogId, ChangelogTranslationSummary[]>()
  if (ids.length === 0) return result
  const rows = await db
    .select({ version: changelogEntryTranslations, revision: changelogEntries.textRevision })
    .from(changelogEntryTranslations)
    .innerJoin(
      changelogEntries,
      eq(changelogEntries.id, changelogEntryTranslations.changelogEntryId)
    )
    .where(inArray(changelogEntryTranslations.changelogEntryId, [...ids]))
  for (const { version, revision } of rows) {
    const id = version.changelogEntryId as ChangelogId
    const list = result.get(id) ?? []
    list.push(summaryOf(version, revision))
    result.set(id, list)
  }
  for (const list of result.values()) list.sort((a, b) => a.locale.localeCompare(b.locale))
  return result
}

export async function readChangelogTranslation(
  id: ChangelogId,
  locale: string
): Promise<ChangelogTranslationDetail> {
  const [revision, row] = await Promise.all([revisionOf(id), requireVersion(id, locale)])
  return detailOf(row, revision)
}

/** Write one language from Markdown: a new version is a draft unless a status is given. */
export async function writeChangelogTranslation(
  id: ChangelogId,
  locale: string,
  input: { title: string; content: string; status?: 'draft' | 'published' },
  /** Who is writing, for the uploads the body may show. */
  writerPrincipalId?: PrincipalId
): Promise<ChangelogTranslationDetail> {
  const row = await upsertChangelogTranslation(
    id,
    {
      locale,
      title: input.title,
      content: input.content,
      status: input.status,
    },
    writerPrincipalId
  )
  return detailOf(row, await revisionOf(id))
}

export async function setChangelogLanguageStatus(
  id: ChangelogId,
  locale: string,
  status: 'draft' | 'published'
): Promise<ChangelogTranslationDetail> {
  const row = await setChangelogTranslationStatus(id, locale, status)
  return detailOf(row, await revisionOf(id))
}

export async function removeChangelogTranslation(id: ChangelogId, locale: string): Promise<void> {
  await requireVersion(id, locale)
  await deleteChangelogTranslation(id, locale)
}

export async function markChangelogTranslationUpToDate(
  id: ChangelogId,
  locale: string
): Promise<ChangelogTranslationDetail> {
  const row = await markChangelogTranslationCurrent(id, locale)
  return detailOf(row, row.sourceRevision)
}

/** "Translate with AI": the outcome, with the draft when one was written. */
export async function requestChangelogAiDraft(
  id: ChangelogId,
  locale: string
): Promise<
  | { kind: 'draft'; translation: ChangelogTranslationDetail }
  | { kind: 'paused'; pausedUntil: string }
  | { kind: 'exists' }
> {
  const outcome: ChangelogTranslateOutcome = await translateChangelogEntry(id, locale)
  if (outcome.kind === 'paused') {
    return { kind: 'paused', pausedUntil: outcome.resumeAt.toISOString() }
  }
  if (outcome.kind === 'exists') return { kind: 'exists' }
  return { kind: 'draft', translation: await readChangelogTranslation(id, locale) }
}

/** An entry's title and body in one language, for the API's `?locale=` reads. */
export interface ChangelogInLanguage {
  title: string
  content: string
  contentJson: TiptapContent | null
  /** The language the text is in. */
  language: string
  /** True when the entry has no published version in the asked language. */
  fellBack: boolean
}

/**
 * Entries in one language: each one's published version in `locale` while
 * readers are offered that language, else its own text. Without `locale`, each in its own language. One query for the
 * whole page.
 */
export async function changelogEntriesInLanguage<
  T extends {
    id: ChangelogId
    title: string
    content: string
    contentJson: TiptapContent | null
    locale: string
  },
>(entries: readonly T[], locale: string | null): Promise<Map<ChangelogId, ChangelogInLanguage>> {
  const result = new Map<ChangelogId, ChangelogInLanguage>()
  const wanted = locale ? entries.filter((e) => e.locale !== locale).map((e) => e.id) : []
  const versions = new Map<ChangelogId, ChangelogTranslation>()
  if (
    locale &&
    wanted.length > 0 &&
    changelogOffersLanguage(await getSupportedLanguages(), locale)
  ) {
    const rows = await db.query.changelogEntryTranslations.findMany({
      where: (t, { and, eq: eqOp, inArray: inArrayOp }) =>
        and(
          inArrayOp(t.changelogEntryId, wanted),
          eqOp(t.locale, locale),
          eqOp(t.status, 'published')
        ),
    })
    for (const row of rows) versions.set(row.changelogEntryId as ChangelogId, row)
  }
  for (const entry of entries) {
    const version = versions.get(entry.id)
    result.set(
      entry.id,
      version
        ? {
            title: version.title,
            content: version.content,
            contentJson: version.contentJson ?? null,
            language: version.locale,
            fellBack: false,
          }
        : {
            title: entry.title,
            content: entry.content,
            contentJson: entry.contentJson,
            language: entry.locale,
            fellBack: locale !== null && entry.locale !== locale,
          }
    )
  }
  return result
}
