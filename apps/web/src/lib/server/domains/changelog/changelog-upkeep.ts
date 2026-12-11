/**
 * Automatic changelog drafts: while "Changelog" is on in the language
 * settings, publishing an entry, or editing a published one, queues an AI
 * draft in each other supported language. They run on the help center's
 * translate queue, so one at the AI allowance waits the way an article does.
 *
 * Turning the switch on, or adding a language, drafts nothing by itself: an
 * entry gets its drafts the next time it is published or edited.
 */
import { db, and, eq, isNull, lte, changelogEntries } from '@/lib/server/db'
import type { ChangelogId } from '@quackback/ids'
import { enqueueJob, enqueueJobs } from '@/lib/server/jobs/job-queue'
import { heldHelpCenterLocales } from '@/lib/server/domains/plan-limits/plan-limits.locales'
import { HELP_CENTER_TRANSLATE_QUEUE } from '@/lib/server/domains/help-center/help-center-translate-jobs'
import { getLanguageConfig } from '@/lib/server/domains/settings/settings.service'
import { getSupportedLanguages } from '@/lib/server/domains/settings/supported-languages'
import { logger } from '@/lib/server/logger'
import {
  changelogTranslationAiAvailable,
  translateChangelogEntry,
} from './changelog-translate.service'
import { changelogLanguagesFor } from './changelog-translations.service'

const log = logger.child({ component: 'changelog-upkeep' })

const DRAFT_ATTEMPTS = 3

export interface ChangelogDraftJob {
  type: 'translate-changelog'
  changelogId: string
  locale: string
  /** Set on a row parked because the AI allowance was used up. */
  paused?: true
}

/** The languages to draft the entry in now, and the text revision they are drafted from. */
async function wantedDrafts(id: ChangelogId): Promise<{ locales: string[]; revision: number }> {
  const none = { locales: [], revision: 0 }
  if (!(await getLanguageConfig()).translateChangelog) return none
  if (!(await changelogTranslationAiAvailable())) return none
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
 * logged, never thrown: a translation outage never blocks a save.
 */
export async function queueChangelogDrafts(id: ChangelogId): Promise<void> {
  try {
    const { locales, revision } = await wantedDrafts(id)
    if (locales.length === 0) return
    await enqueueJobs(
      locales.map((locale) => ({
        queue: HELP_CENTER_TRANSLATE_QUEUE,
        payload: { type: 'translate-changelog', changelogId: id, locale },
        dedupeKey: `changelog:${id}:${locale}:${revision}`,
        maxAttempts: DRAFT_ATTEMPTS,
      }))
    )
  } catch (err) {
    log.error({ err, changelog_id: id }, 'failed to queue changelog drafts')
  }
}

/** Draft one entry in one language, if it is still wanted. */
export async function runChangelogDraft({ changelogId, locale }: ChangelogDraftJob): Promise<void> {
  const id = changelogId as ChangelogId
  if (!(await wantedDrafts(id)).locales.includes(locale)) return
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
