/**
 * Automatic changelog drafts: while "Changelog" is on in the language
 * settings, publishing an entry, or editing a published one, queues an AI
 * draft in each other supported language. They run on the help center's
 * translate queue, so one at the AI allowance waits the way an article does.
 *
 * Turning the switch on, or adding a language, drafts nothing by itself: an
 * entry gets its drafts the next time it is published or edited.
 */
import {
  db,
  and,
  eq,
  gte,
  inArray,
  isNull,
  lte,
  or,
  sql,
  changelogEntries,
  type Transaction,
} from '@/lib/server/db'
import type { ChangelogId } from '@quackback/ids'
import { enqueueJob, enqueueJobs } from '@/lib/server/jobs/job-queue'
import { heldHelpCenterLocales } from '@/lib/server/domains/plan-limits/plan-limits.locales'
import { HELP_CENTER_TRANSLATE_QUEUE } from '@/lib/server/translation/translate-queue'
import { getLanguageConfig } from '@/lib/server/domains/settings/settings.service'
import { getSupportedLanguages } from '@/lib/server/domains/settings/supported-languages'
import { getExecuteRows } from '@/lib/server/utils/execute-rows'
import { logger } from '@/lib/server/logger'
import {
  changelogTranslationAiAvailable,
  translateChangelogEntry,
} from './changelog-translate.service'
import { changelogLanguagesFor } from './changelog-translations.service'

const log = logger.child({ component: 'changelog-upkeep' })

const DRAFT_ATTEMPTS = 3

/** How long after an entry is published or edited the catch-up retries its drafts. */
const CATCH_UP_MS = 3 * 24 * 60 * 60 * 1000

export interface ChangelogDraftJob {
  type: 'translate-changelog'
  changelogId: string
  locale: string
}

/** Whether entries get drafts now: the switch is on and AI translation can run. */
export async function changelogDraftsOn(): Promise<boolean> {
  return (await getLanguageConfig()).translateChangelog && (await changelogTranslationAiAvailable())
}

/** The languages to draft the entry in now, and the text revision they are drafted from. */
async function wantedDrafts(id: ChangelogId): Promise<{ locales: string[]; revision: number }> {
  const none = { locales: [], revision: 0 }
  if (!(await changelogDraftsOn())) return none
  const [entry] = await db
    .select({ locale: changelogEntries.locale, revision: changelogEntries.textRevision })
    .from(changelogEntries)
    .where(
      and(
        eq(changelogEntries.id, id),
        isNull(changelogEntries.deletedAt),
        lte(changelogEntries.publishedAt, new Date())
      )
    )
  if (!entry) return none
  const languages = await getSupportedLanguages()
  const held = new Set(await heldHelpCenterLocales(languages.extra))
  const locales = changelogLanguagesFor(languages, entry.locale).filter((l) => !held.has(l))
  return { locales, revision: entry.revision }
}

/**
 * Queue an entry's drafts, once per language and text revision. Errors are
 * logged, never thrown: a translation outage never blocks a save. One that
 * failed runs again; `onlyFailed` queues no others.
 */
export async function queueChangelogDrafts(
  id: ChangelogId,
  { onlyFailed = false } = {}
): Promise<void> {
  try {
    const { locales, revision } = await wantedDrafts(id)
    if (locales.length === 0) return
    await db.transaction(async (tx) => {
      const failed = await dropFailedDrafts(tx, id)
      const queued = onlyFailed ? locales.filter((locale) => failed.includes(locale)) : locales
      await enqueueJobs(
        queued.map((locale) => ({
          queue: HELP_CENTER_TRANSLATE_QUEUE,
          payload: { type: 'translate-changelog', changelogId: id, locale },
          dedupeKey: `changelog:${id}:${locale}:${revision}`,
          maxAttempts: DRAFT_ATTEMPTS,
        })),
        { executor: tx }
      )
    })
  } catch (err) {
    log.error({ err, changelog_id: id }, 'failed to queue changelog drafts')
  }
}

/** Remove an entry's failed jobs, so they can be queued again. Returns their languages. */
async function dropFailedDrafts(tx: Transaction, id: ChangelogId): Promise<string[]> {
  const result = await tx.execute(sql`
    DELETE FROM job_queue
    WHERE queue = ${HELP_CENTER_TRANSLATE_QUEUE} AND status = 'failed'
      AND payload->>'type' = 'translate-changelog' AND payload->>'changelogId' = ${id}
    RETURNING payload->>'locale' AS locale
  `)
  return getExecuteRows<{ locale: string }>(result).map((row) => row.locale)
}

/**
 * The daily catch-up: queue again the drafts whose job failed, for entries
 * published or edited lately, so one that always fails is not tried for ever.
 */
export async function retryFailedChangelogDrafts(): Promise<void> {
  if (!(await changelogDraftsOn())) return
  const result = await db.execute(sql`
    SELECT DISTINCT payload->>'changelogId' AS id FROM job_queue
    WHERE queue = ${HELP_CENTER_TRANSLATE_QUEUE} AND status = 'failed'
      AND payload->>'type' = 'translate-changelog'
  `)
  const ids = getExecuteRows<{ id: ChangelogId }>(result).map((row) => row.id)
  if (ids.length === 0) return
  const since = new Date(Date.now() - CATCH_UP_MS)
  const recent = await db
    .select({ id: changelogEntries.id })
    .from(changelogEntries)
    .where(
      and(
        inArray(changelogEntries.id, ids),
        or(gte(changelogEntries.publishedAt, since), gte(changelogEntries.updatedAt, since))
      )
    )
  for (const { id } of recent) {
    await queueChangelogDrafts(id, { onlyFailed: true })
  }
}

/** Draft one entry in one language, if it is still wanted. */
export async function runChangelogDraft(
  { changelogId, locale }: ChangelogDraftJob,
  jobId: string
): Promise<void> {
  const id = changelogId as ChangelogId
  if (!(await wantedDrafts(id)).locales.includes(locale)) {
    // Wanted again, for the same text, it may be queued again.
    await db.execute(sql`UPDATE job_queue SET dedupe_key = NULL WHERE job_id = ${jobId}`)
    return
  }
  const outcome = await translateChangelogEntry(id, locale, { refreshAiDraft: true })
  if (outcome.kind !== 'paused') return
  await enqueueJob({
    queue: HELP_CENTER_TRANSLATE_QUEUE,
    payload: { type: 'translate-changelog', changelogId, locale, paused: true },
    dedupeKey: `paused:changelog:${id}:${locale}:${outcome.resumeAt.toISOString()}`,
    runAt: outcome.resumeAt,
    maxAttempts: DRAFT_ATTEMPTS,
  })
}
