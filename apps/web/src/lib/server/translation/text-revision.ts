/**
 * Text revisions: how a translated item tells its translations that its text
 * changed.
 *
 * An item counts changes to its translatable text in a `text_revision`
 * column. Each translation records the revision it was made from, so a
 * translation whose revision is lower than its item's needs an update. Only a
 * real change to the title, description or body moves the count: a save that
 * moves the item or changes its audience leaves its translations current.
 */
import type { SQL } from 'drizzle-orm'
import type { AnyPgColumn } from 'drizzle-orm/pg-core'
import { sql, or, type TranslationSourceText } from '@/lib/server/db'

/** The columns of a translated item that `nextTextRevision` compares. */
export interface TextRevisionColumns {
  textRevision: AnyPgColumn
  title: AnyPgColumn
  /** Absent for an item with no description. */
  description?: AnyPgColumn
  content: AnyPgColumn
}

/** The text of an item a translation is made from. */
export function sourceTextOf(item: {
  title: string
  description?: string | null
  content: string
}): TranslationSourceText {
  return {
    title: item.title,
    description: item.description ?? null,
    content: item.content,
  }
}

/**
 * The item's text revision after an update that writes `next`: one more when
 * the title, description or body really changes, else the same. Editors send
 * every field on each save, so this is compared in the UPDATE itself,
 * against the row as it is.
 */
export function nextTextRevision(
  columns: TextRevisionColumns,
  next: {
    title?: string
    description?: string | null
    content?: string
  }
): SQL {
  const changes = [
    next.title !== undefined ? sql`${columns.title} IS DISTINCT FROM ${next.title}` : null,
    next.description !== undefined && columns.description
      ? sql`${columns.description} IS DISTINCT FROM ${next.description}`
      : null,
    next.content !== undefined ? sql`${columns.content} IS DISTINCT FROM ${next.content}` : null,
  ].filter((c): c is SQL => c !== null)
  if (changes.length === 0) return sql`${columns.textRevision}`
  return sql`CASE WHEN ${or(...changes)} THEN ${columns.textRevision} + 1 ELSE ${columns.textRevision} END`
}

/** True when an update writes any of the text translations are made from. */
export function touchesTranslatedText(input: {
  title?: unknown
  description?: unknown
  content?: unknown
  contentJson?: unknown
}): boolean {
  return (
    input.title !== undefined ||
    input.description !== undefined ||
    input.content !== undefined ||
    input.contentJson !== undefined
  )
}
