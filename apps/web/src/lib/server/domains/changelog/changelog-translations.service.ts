/**
 * An entry's versions in other languages. The entry's own title and body
 * stay on changelog_entries in the entry's own language; every other
 * language is a row in changelog_entry_translations with its own draft or
 * published state.
 *
 * The languages an entry offers are the supported languages, less its own. An
 * entry keeps its own language when the default language changes, so an older
 * entry can offer the new default language.
 */
import {
  db,
  isNotNull,
  eq,
  and,
  isNull,
  changelogEntries,
  changelogEntryTranslations,
  type ChangelogSourceText,
  type TiptapContent,
  type TranslationCheckResult,
} from '@/lib/server/db'
import type { ChangelogId, PrincipalId } from '@quackback/ids'
import { NotFoundError, ValidationError } from '@/lib/shared/errors'
import { markdownToTiptapJson, projectContentJsonToMarkdown } from '@/lib/server/markdown-tiptap'
import { rehostExternalImages } from '@/lib/server/content/rehost-images'
import { promoteInlineFiles } from '@/lib/server/domains/files/files.inline'
import {
  getSupportedLanguages,
  type SupportedLanguages,
} from '@/lib/server/domains/settings/supported-languages'
import { assertHelpCenterLocaleEditable } from '@/lib/server/domains/plan-limits/plan-limits.locales'
import { logger } from '@/lib/server/logger'

const log = logger.child({ component: 'changelog-translations' })

export type ChangelogTranslation = typeof changelogEntryTranslations.$inferSelect
export type ChangelogTranslationStatus = 'draft' | 'published'

/** Where a language stands for one entry, for the editor's language bar. */
export type ChangelogLanguageState = 'missing' | 'draft' | 'published' | 'needs_update'

export interface ChangelogLanguageOverview {
  locale: string
  state: ChangelogLanguageState
  title: string | null
}

// ============================================================================
// Which languages an entry offers
// ============================================================================

/** The languages an entry written in `own` can have versions in. */
export function changelogLanguagesFor(languages: SupportedLanguages, own: string): string[] {
  return [languages.defaultLanguage, ...languages.extra].filter((l) => l !== own)
}

/**
 * Whether readers of `locale` are offered changelog versions in it, so a
 * reader of that language with no version gets the notice that the entry is
 * not translated yet.
 */
export function changelogOffersLanguage(languages: SupportedLanguages, locale: string): boolean {
  return locale === languages.defaultLanguage || languages.extra.includes(locale)
}

/** The entry's own language and text, or null when there is no such entry. */
export async function getChangelogSource(id: ChangelogId): Promise<{
  locale: string
  revision: number
  text: ChangelogSourceText
  contentJson: TiptapContent | null
  principalId: string | null
} | null> {
  const row = await db.query.changelogEntries.findFirst({
    where: and(eq(changelogEntries.id, id), isNull(changelogEntries.deletedAt)),
    columns: {
      locale: true,
      textRevision: true,
      title: true,
      content: true,
      contentJson: true,
      principalId: true,
    },
  })
  if (!row) return null
  return {
    locale: row.locale,
    revision: row.textRevision,
    text: { title: row.title, content: row.content },
    contentJson: row.contentJson ?? null,
    principalId: row.principalId,
  }
}

async function requireOfferedLanguage(id: ChangelogId, locale: string) {
  await assertHelpCenterLocaleEditable(locale)
  const [source, languages] = await Promise.all([getChangelogSource(id), getSupportedLanguages()])
  if (!source) {
    throw new NotFoundError('CHANGELOG_NOT_FOUND', `Changelog entry with ID ${id} not found`)
  }
  if (source.locale === locale) {
    throw new ValidationError(
      'TRANSLATION_IN_OWN_LANGUAGE',
      'This entry is already written in this language. Edit it directly instead of adding a version.'
    )
  }
  if (!changelogLanguagesFor(languages, source.locale).includes(locale)) {
    throw new ValidationError(
      'CHANGELOG_LANGUAGE_NOT_OFFERED',
      `The changelog does not offer ${locale}. Add it to the supported languages first.`
    )
  }
  return source
}

// ============================================================================
// Reads
// ============================================================================

export async function listChangelogTranslations(id: ChangelogId): Promise<ChangelogTranslation[]> {
  return db.query.changelogEntryTranslations.findMany({
    where: eq(changelogEntryTranslations.changelogEntryId, id),
  })
}

export async function getChangelogTranslation(
  id: ChangelogId,
  locale: string
): Promise<ChangelogTranslation | null> {
  const row = await db.query.changelogEntryTranslations.findFirst({
    where: and(
      eq(changelogEntryTranslations.changelogEntryId, id),
      eq(changelogEntryTranslations.locale, locale)
    ),
  })
  return row ?? null
}

/** Where a version stands against its entry's text. */
export function stateOf(
  version: Pick<ChangelogTranslation, 'status' | 'sourceRevision'> | undefined,
  revision: number
): ChangelogLanguageState {
  if (!version) return 'missing'
  if (version.status === 'draft') return 'draft'
  return version.sourceRevision < revision ? 'needs_update' : 'published'
}

/** One row per language the entry offers, for the editor's language bar. */
export async function getChangelogLanguageOverview(id: ChangelogId): Promise<{
  locale: string
  languages: ChangelogLanguageOverview[]
}> {
  const [source, languages, rows] = await Promise.all([
    getChangelogSource(id),
    getSupportedLanguages(),
    listChangelogTranslations(id),
  ])
  if (!source) {
    throw new NotFoundError('CHANGELOG_NOT_FOUND', `Changelog entry with ID ${id} not found`)
  }
  const byLocale = new Map(rows.map((row) => [row.locale, row]))
  return {
    locale: source.locale,
    languages: changelogLanguagesFor(languages, source.locale).map((locale) => {
      const row = byLocale.get(locale)
      return { locale, state: stateOf(row, source.revision), title: row?.title ?? null }
    }),
  }
}

/** The text a reader of `locale` gets for an entry, for the publish email. */
export interface ChangelogVersionForLocale {
  title: string
  content: string
  contentJson: TiptapContent | null
  /** The language the text is written in. */
  locale: string
  /** True when the text is a published version, not the entry's own. */
  translated: boolean
  /** When the text last changed. */
  updatedAt: Date
}

/**
 * The entry's published version in `locale`, else its own text (always, for
 * a null `locale`). A draft version never counts. Null when there is no such
 * entry.
 */
export async function getChangelogVersionForLocale(
  id: ChangelogId,
  locale: string | null
): Promise<ChangelogVersionForLocale | null> {
  const entry = await db.query.changelogEntries.findFirst({
    where: eq(changelogEntries.id, id),
    columns: { title: true, content: true, contentJson: true, locale: true, updatedAt: true },
  })
  if (!entry) return null
  if (locale && entry.locale !== locale) {
    const version = await getChangelogTranslation(id, locale)
    if (version && version.status === 'published') {
      return {
        title: version.title,
        content: version.content,
        contentJson: version.contentJson ?? null,
        locale,
        translated: true,
        updatedAt: version.updatedAt,
      }
    }
  }
  return {
    title: entry.title,
    content: entry.content,
    contentJson: entry.contentJson ?? null,
    locale: entry.locale,
    translated: false,
    updatedAt: entry.updatedAt,
  }
}

// ============================================================================
// Writes
// ============================================================================

export interface UpsertChangelogTranslationInput {
  locale: string
  title: string
  /** Markdown; derived from `contentJson` when only that is sent. */
  content?: string
  contentJson?: TiptapContent | null
  /** The state to set; a new version starts as a draft, a saved one keeps its own. */
  status?: ChangelogTranslationStatus
}

function validTitle(title: string): string {
  const trimmed = title.trim()
  if (!trimmed) throw new ValidationError('VALIDATION_ERROR', 'Title is required')
  if (trimmed.length > 200) {
    throw new ValidationError('VALIDATION_ERROR', 'Title must not exceed 200 characters')
  }
  return trimmed
}

/**
 * Create or update an entry's version in one language. A new version records
 * the entry's text revision it was made from; saving an existing one keeps
 * that record, so a version behind its entry stays marked until a person
 * marks it up to date. A person's save clears the checks of an AI draft.
 */
export async function upsertChangelogTranslation(
  id: ChangelogId,
  input: UpsertChangelogTranslationInput,
  /** Who is writing, for the uploads the body may show (as `createChangelog`'s author). */
  writerPrincipalId?: PrincipalId
): Promise<ChangelogTranslation> {
  const source = await requireOfferedLanguage(id, input.locale)
  const title = validTitle(input.title)
  const markdown = (input.content ?? '').trim()
  const existing = await db.query.changelogEntryTranslations.findFirst({
    where: and(
      eq(changelogEntryTranslations.changelogEntryId, id),
      eq(changelogEntryTranslations.locale, input.locale)
    ),
    columns: { contentJson: true },
  })
  // Only the team writes translations: any staged upload may be shown.
  const promoted = await promoteInlineFiles(input.contentJson ?? markdownToTiptapJson(markdown), {
    contentType: 'changelog',
    sender: { principalId: writerPrincipalId ?? null, canAttachAnyFile: true },
    previous: existing?.contentJson,
  })
  // The rest of the write runs inside: its failure deletes the copies made.
  const row = await promoted.run(async (parsed) => {
    const contentJson = await rehostExternalImages(parsed, {
      contentType: 'changelog',
      principalId: source.principalId ?? undefined,
    })
    const content = projectContentJsonToMarkdown(contentJson, markdown)
    const [written] = await db
      .insert(changelogEntryTranslations)
      .values({
        changelogEntryId: id,
        locale: input.locale,
        title,
        content,
        contentJson,
        sourceRevision: source.revision,
        sourceText: source.text,
        ...(input.status ? { status: input.status } : {}),
      })
      .onConflictDoUpdate({
        target: [changelogEntryTranslations.changelogEntryId, changelogEntryTranslations.locale],
        set: {
          title,
          content,
          contentJson,
          checkResult: null,
          ...(input.status ? { status: input.status } : {}),
          updatedAt: new Date(),
        },
      })
      .returning()
    return written
  })
  log.info({ changelog_id: id, locale: input.locale, status: row.status }, 'version saved')
  return row
}

export interface ChangelogAiDraft {
  locale: string
  title: string
  content: string
  contentJson: TiptapContent
  sourceRevision: number
  sourceText: ChangelogSourceText
  checkResult: TranslationCheckResult
}

/**
 * Write an AI draft for a language with no version yet. Insert only: a
 * version a person saved while the AI call ran is kept. Returns whether the
 * draft was written.
 */
export async function insertChangelogTranslationDraft(
  id: ChangelogId,
  input: ChangelogAiDraft
): Promise<boolean> {
  const rows = await db
    .insert(changelogEntryTranslations)
    .values({ changelogEntryId: id, ...input, status: 'draft' })
    .onConflictDoNothing()
    .returning({ id: changelogEntryTranslations.id })
  return rows.length > 0
}

/**
 * An AI draft no person has saved, published or marked up to date (each clears
 * its checks), behind the entry's text.
 */
export function isOutdatedAiDraft(version: ChangelogTranslation, revision: number): boolean {
  return (
    version.status === 'draft' && version.checkResult !== null && version.sourceRevision < revision
  )
}

/**
 * Put a newer AI draft in place of `draft`. One a person saved, published or
 * marked current while the AI call ran is kept. Returns whether it was written.
 */
export async function replaceAiDraft(
  draft: ChangelogTranslation,
  input: ChangelogAiDraft
): Promise<boolean> {
  const rows = await db
    .update(changelogEntryTranslations)
    .set({ ...input, updatedAt: new Date() })
    .where(
      and(
        eq(changelogEntryTranslations.id, draft.id),
        eq(changelogEntryTranslations.status, 'draft'),
        isNotNull(changelogEntryTranslations.checkResult),
        eq(changelogEntryTranslations.sourceRevision, draft.sourceRevision)
      )
    )
    .returning({ id: changelogEntryTranslations.id })
  return rows.length > 0
}

/** Publish or unpublish a version. It is a person's from then on, so its AI checks go. */
export async function setChangelogTranslationStatus(
  id: ChangelogId,
  locale: string,
  status: ChangelogTranslationStatus
): Promise<ChangelogTranslation> {
  await assertHelpCenterLocaleEditable(locale)
  const [row] = await db
    .update(changelogEntryTranslations)
    .set({ status, checkResult: null, updatedAt: new Date() })
    .where(
      and(
        eq(changelogEntryTranslations.changelogEntryId, id),
        eq(changelogEntryTranslations.locale, locale)
      )
    )
    .returning()
  if (!row) {
    throw new NotFoundError(
      'CHANGELOG_TRANSLATION_NOT_FOUND',
      'Save this language version before publishing it'
    )
  }
  log.info({ changelog_id: id, locale, status }, 'version status changed')
  return row
}

export async function deleteChangelogTranslation(id: ChangelogId, locale: string): Promise<void> {
  await db
    .delete(changelogEntryTranslations)
    .where(
      and(
        eq(changelogEntryTranslations.changelogEntryId, id),
        eq(changelogEntryTranslations.locale, locale)
      )
    )
  log.info({ changelog_id: id, locale }, 'version deleted')
}

/**
 * Record that a version matches its entry's current text, after a person
 * checked it ("Mark as up to date"). It is theirs from then on, so its AI
 * checks go.
 */
export async function markChangelogTranslationCurrent(
  id: ChangelogId,
  locale: string
): Promise<ChangelogTranslation> {
  await assertHelpCenterLocaleEditable(locale)
  const source = await getChangelogSource(id)
  if (!source) {
    throw new NotFoundError('CHANGELOG_NOT_FOUND', `Changelog entry with ID ${id} not found`)
  }
  const [row] = await db
    .update(changelogEntryTranslations)
    .set({
      sourceRevision: source.revision,
      sourceText: source.text,
      checkResult: null,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(changelogEntryTranslations.changelogEntryId, id),
        eq(changelogEntryTranslations.locale, locale)
      )
    )
    .returning()
  if (!row) {
    throw new NotFoundError(
      'CHANGELOG_TRANSLATION_NOT_FOUND',
      `This entry has no version in ${locale}`
    )
  }
  return row
}
