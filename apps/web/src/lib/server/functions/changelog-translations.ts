/**
 * Server functions for a changelog entry's versions in other languages, for
 * the editor's language bar: where each language stands, one version's
 * text, and saving, publishing, deleting, marking up to date and drafting
 * one with AI.
 */
import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import { changelogIdSchema } from '@quackback/ids/zod'
import type { ChangelogId, PrincipalId } from '@quackback/ids'
import { requireAuth } from './auth-helpers'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { SUPPORTED_LOCALES } from '@/lib/shared/i18n'
import { sanitizeTiptapContent } from '@/lib/server/sanitize-tiptap'
import type { TiptapContent } from '@/lib/shared/db-types'
import { MAX_MARKDOWN_LENGTH, MARKDOWN_TOO_LONG } from '@/lib/shared/markdown-length'

const locale = z.enum(SUPPORTED_LOCALES)
const versionKey = z.object({ entryId: changelogIdSchema, locale })

export const saveChangelogTranslationSchema = versionKey.extend({
  title: z.string().min(1).max(200),
  content: z.string().max(MAX_MARKDOWN_LENGTH, MARKDOWN_TOO_LONG).optional(),
  contentJson: z.unknown().optional(),
  status: z.enum(['draft', 'published']).optional(),
})

/** A version as the editor reads it. */
function forClient<
  T extends {
    locale: string
    title: string
    content: string
    contentJson: unknown
    status: 'draft' | 'published'
    sourceRevision: number
    checkResult: unknown
    updatedAt: Date
  },
>(row: T) {
  return {
    locale: row.locale,
    title: row.title,
    content: row.content,
    contentJson: (row.contentJson ?? null) as TiptapContent | null,
    status: row.status,
    sourceRevision: row.sourceRevision,
    checkResult: row.checkResult as {
      ok: boolean
      problems: { code: string; detail?: string }[]
    } | null,
    updatedAt: row.updatedAt.toISOString(),
  }
}

/**
 * Where each language the entry offers stands, and whether AI can draft one.
 * The reads need only draft access, like the REST GETs; every write needs
 * changelog.manage.
 */
export const getChangelogLanguagesFn = createServerFn({ method: 'GET' })
  .validator(z.object({ entryId: changelogIdSchema }))
  .handler(async ({ data }) => {
    await requireAuth({ permission: PERMISSIONS.CHANGELOG_VIEW_DRAFT })
    const [{ getChangelogLanguageOverview }, { changelogTranslationAiAvailable }] =
      await Promise.all([
        import('@/lib/server/domains/changelog/changelog-translations.service'),
        import('@/lib/server/domains/changelog/changelog-translate.service'),
      ])
    const [overview, aiAvailable] = await Promise.all([
      getChangelogLanguageOverview(data.entryId as ChangelogId),
      changelogTranslationAiAvailable(),
    ])
    return { ...overview, aiAvailable }
  })

export const getChangelogTranslationFn = createServerFn({ method: 'GET' })
  .validator(versionKey)
  .handler(async ({ data }) => {
    await requireAuth({ permission: PERMISSIONS.CHANGELOG_VIEW_DRAFT })
    const [{ getChangelogTranslation }, { editorContentJson }] = await Promise.all([
      import('@/lib/server/domains/changelog/changelog-translations.service'),
      import('@/lib/server/domains/changelog/changelog-editor-doc'),
    ])
    const row = await getChangelogTranslation(data.entryId as ChangelogId, data.locale)
    return row
      ? forClient({ ...row, contentJson: editorContentJson(row.contentJson, row.content) })
      : null
  })

export const saveChangelogTranslationFn = createServerFn({ method: 'POST' })
  .validator(saveChangelogTranslationSchema)
  .handler(async ({ data }) => {
    const auth = await requireAuth({ permission: PERMISSIONS.CHANGELOG_MANAGE })
    const { upsertChangelogTranslation } =
      await import('@/lib/server/domains/changelog/changelog-translations.service')
    const row = await upsertChangelogTranslation(
      data.entryId as ChangelogId,
      {
        locale: data.locale,
        title: data.title,
        content: data.content,
        contentJson: data.contentJson
          ? sanitizeTiptapContent(data.contentJson as TiptapContent, { keepPipelineMedia: true })
          : null,
        status: data.status,
      },
      auth.principal.id as PrincipalId
    )
    return forClient(row)
  })

export const setChangelogTranslationStatusFn = createServerFn({ method: 'POST' })
  .validator(versionKey.extend({ status: z.enum(['draft', 'published']) }))
  .handler(async ({ data }) => {
    await requireAuth({ permission: PERMISSIONS.CHANGELOG_MANAGE })
    const { setChangelogTranslationStatus } =
      await import('@/lib/server/domains/changelog/changelog-translations.service')
    return forClient(
      await setChangelogTranslationStatus(data.entryId as ChangelogId, data.locale, data.status)
    )
  })

export const deleteChangelogTranslationFn = createServerFn({ method: 'POST' })
  .validator(versionKey)
  .handler(async ({ data }) => {
    await requireAuth({ permission: PERMISSIONS.CHANGELOG_MANAGE })
    const { deleteChangelogTranslation } =
      await import('@/lib/server/domains/changelog/changelog-translations.service')
    await deleteChangelogTranslation(data.entryId as ChangelogId, data.locale)
    return { ok: true as const }
  })

export const markChangelogTranslationCurrentFn = createServerFn({ method: 'POST' })
  .validator(versionKey)
  .handler(async ({ data }) => {
    await requireAuth({ permission: PERMISSIONS.CHANGELOG_MANAGE })
    const { markChangelogTranslationCurrent } =
      await import('@/lib/server/domains/changelog/changelog-translations.service')
    return forClient(
      await markChangelogTranslationCurrent(data.entryId as ChangelogId, data.locale)
    )
  })

/** An AI draft of a language the entry has no version in. */
export const translateChangelogEntryFn = createServerFn({ method: 'POST' })
  .validator(versionKey)
  .handler(async ({ data }) => {
    await requireAuth({ permission: PERMISSIONS.CHANGELOG_MANAGE })
    const { translateChangelogEntry } =
      await import('@/lib/server/domains/changelog/changelog-translate.service')
    const outcome = await translateChangelogEntry(data.entryId as ChangelogId, data.locale)
    return outcome.kind === 'paused'
      ? { kind: 'paused' as const, resumeAt: outcome.resumeAt.toISOString() }
      : outcome
  })

/**
 * Who the publish email would reach, by the language each email is written
 * in, for the count beside the send switch. `segmentIds` is the editor's
 * targeting as it stands, saved or not.
 */
export const previewChangelogEmailAudienceFn = createServerFn({ method: 'GET' })
  .validator(
    z.object({
      entryId: changelogIdSchema,
      segmentIds: z.array(z.string().min(1)).max(100).optional(),
    })
  )
  .handler(async ({ data }) => {
    const auth = await requireAuth({ permission: PERMISSIONS.CHANGELOG_MANAGE })
    const { previewChangelogEmailAudience } =
      await import('@/lib/server/domains/changelog/changelog-email-audience')
    return previewChangelogEmailAudience(data.entryId as ChangelogId, auth.principal.id, {
      segmentIds: data.segmentIds,
    })
  })
