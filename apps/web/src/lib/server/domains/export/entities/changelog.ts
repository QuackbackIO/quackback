/**
 * Changelog entries exporter, and their versions in other languages.
 */
import { db, changelogEntries, changelogEntryTranslations, asc, eq, isNull } from '@/lib/server/db'
import { escapeCSV } from '@/lib/server/utils/csv'
import type { EntityExporter } from '../types'

const iso = (d: Date | null | undefined) => (d ? d.toISOString() : '')

async function fetchChangelog(offset: number, limit: number) {
  return db.query.changelogEntries.findMany({
    where: isNull(changelogEntries.deletedAt),
    orderBy: [asc(changelogEntries.createdAt), asc(changelogEntries.id)],
    offset,
    limit,
    columns: {
      id: true,
      title: true,
      content: true,
      publishedAt: true,
      displayDate: true,
      viewCount: true,
      locale: true,
      createdAt: true,
      updatedAt: true,
    },
  })
}
type ChangelogRow = Awaited<ReturnType<typeof fetchChangelog>>[number]

export const changelogExporter: EntityExporter<ChangelogRow> = {
  key: 'changelog_entries',
  fileName: 'changelog.csv',
  pageSize: 5000,
  header: 'id,title,content,published_at,display_date,view_count,created_at,updated_at,locale',
  fetchPage: fetchChangelog,
  serialize: (e) =>
    [
      e.id,
      escapeCSV(e.title),
      escapeCSV(e.content),
      iso(e.publishedAt),
      iso(e.displayDate),
      String(e.viewCount),
      iso(e.createdAt),
      iso(e.updatedAt),
      e.locale,
    ].join(','),
}

async function fetchChangelogTranslations(offset: number, limit: number) {
  return db
    .select({
      id: changelogEntryTranslations.id,
      changelogEntryId: changelogEntryTranslations.changelogEntryId,
      locale: changelogEntryTranslations.locale,
      title: changelogEntryTranslations.title,
      content: changelogEntryTranslations.content,
      status: changelogEntryTranslations.status,
      createdAt: changelogEntryTranslations.createdAt,
      updatedAt: changelogEntryTranslations.updatedAt,
    })
    .from(changelogEntryTranslations)
    .innerJoin(
      changelogEntries,
      eq(changelogEntries.id, changelogEntryTranslations.changelogEntryId)
    )
    .where(isNull(changelogEntries.deletedAt))
    .orderBy(asc(changelogEntryTranslations.createdAt), asc(changelogEntryTranslations.id))
    .offset(offset)
    .limit(limit)
}
type ChangelogTranslationRow = Awaited<ReturnType<typeof fetchChangelogTranslations>>[number]

/** Each entry's versions in other languages, beside changelog.csv. */
export const changelogTranslationsExporter: EntityExporter<ChangelogTranslationRow> = {
  key: 'changelog_entry_translations',
  fileName: 'changelog_translations.csv',
  pageSize: 5000,
  header: 'id,changelog_entry_id,locale,title,content,status,created_at,updated_at',
  fetchPage: fetchChangelogTranslations,
  serialize: (t) =>
    [
      t.id,
      t.changelogEntryId,
      t.locale,
      escapeCSV(t.title),
      escapeCSV(t.content),
      t.status,
      iso(t.createdAt),
      iso(t.updatedAt),
    ].join(','),
}
