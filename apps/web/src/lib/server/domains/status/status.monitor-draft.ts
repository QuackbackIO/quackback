/**
 * What a Not posted incident posts with, by default: the title "<name on the
 * status page> is down" and a holding line, unless the team edited the draft.
 * Post, the Overview preview and the incident page all read it from here, so
 * each shows exactly what a Post would publish.
 */
type Monitor = { name: string; publicName: string | null }

/** The name visitors read. */
export function publicNameOf(monitor: Monitor): string {
  return monitor.publicName?.trim() || monitor.name
}

/** The title a Post gives a new incident: the draft's, or "<public name> is down". */
export function postTitle(draftTitle: string | null, monitor: Monitor): string {
  return draftTitle?.trim() || `${publicNameOf(monitor)} is down`
}

/** The first update a Post gives a new incident: the draft's, or a holding line. */
export function postBody(draftBody: string | null, monitor: Monitor): string {
  return (
    draftBody?.trim() ||
    `We are investigating an issue with ${publicNameOf(monitor)} and will share an update soon.`
  )
}

/** The title a Not posted incident posts with: its draft, else "<name> is down". */
export function draftTitleOf(downtime: { draftTitle: string | null }, monitor: Monitor): string {
  return postTitle(downtime.draftTitle, monitor)
}

/** The first update a Not posted incident posts with: its draft, else a holding line. */
export function draftBodyOf(downtime: { draftBody: string | null }, monitor: Monitor): string {
  return postBody(downtime.draftBody, monitor)
}
