/**
 * What a Not posted incident posts with, by default: the title "<name on the
 * status page> is down" and a holding line, in the workspace's main language
 * (`status.monitor-words.ts`), unless the team edited the draft. Post, the
 * Overview preview and the incident page all read it from here, so each
 * shows exactly what a Post would publish.
 */
import { ENGLISH_MONITOR_WORDS, type MonitorPublicWords } from './status.monitor-words'

type Monitor = { name: string; publicName: string | null }

/** The name visitors read. */
export function publicNameOf(monitor: Monitor): string {
  return monitor.publicName?.trim() || monitor.name
}

/** The title a Post gives a new incident: the draft's, or "<public name> is down". */
export function postTitle(
  draftTitle: string | null,
  monitor: Monitor,
  words: MonitorPublicWords = ENGLISH_MONITOR_WORDS
): string {
  return draftTitle?.trim() || words.isDown(publicNameOf(monitor))
}

/** The first update a Post gives a new incident: the draft's, or a holding line. */
export function postBody(
  draftBody: string | null,
  monitor: Monitor,
  words: MonitorPublicWords = ENGLISH_MONITOR_WORDS
): string {
  return draftBody?.trim() || words.investigating(publicNameOf(monitor))
}

/** The draft a Not posted incident starts with. */
export function initialDraft(monitor: Monitor, words: MonitorPublicWords) {
  return { draftTitle: postTitle(null, monitor, words), draftBody: postBody(null, monitor, words) }
}

/** The title a Not posted incident posts with: its draft, else "<name> is down". */
export function draftTitleOf(
  downtime: { draftTitle: string | null },
  monitor: Monitor,
  words?: MonitorPublicWords
): string {
  return postTitle(downtime.draftTitle, monitor, words)
}

/** The first update a Not posted incident posts with: its draft, else a holding line. */
export function draftBodyOf(
  downtime: { draftBody: string | null },
  monitor: Monitor,
  words?: MonitorPublicWords
): string {
  return postBody(downtime.draftBody, monitor, words)
}
