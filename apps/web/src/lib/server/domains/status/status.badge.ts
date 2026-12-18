/**
 * Status badges: a small SVG image a workspace embeds in a README or on its
 * own site, saying whether the whole status page, or one public monitor, is
 * Up, has Issues, is Down, or is Unknown (the page or monitor is not public).
 *
 * The words are fixed English, like every badge of this kind, so one cached
 * copy is right for every reader. Pure: no I/O.
 */
import type { StatusComponentStatus } from './status.types'

export type StatusBadgeState = 'up' | 'issues' | 'down' | 'unknown'

const STATE_WORD: Record<StatusBadgeState, string> = {
  up: 'Up',
  issues: 'Issues',
  down: 'Down',
  unknown: 'Unknown',
}

/** Fills that hold white text at 4.5:1 or better. */
const STATE_FILL: Record<StatusBadgeState, string> = {
  up: '#15803d',
  issues: '#b45309',
  down: '#b91c1c',
  unknown: '#6b7280',
}
const LABEL_FILL = '#3f3f46'

/**
 * The badge state of a public status. A major outage is Down; any lesser
 * problem, and maintenance, is Issues. Null (nothing public to read) is Unknown.
 */
export function badgeStateOf(status: StatusComponentStatus | null): StatusBadgeState {
  switch (status) {
    case null:
      return 'unknown'
    case 'operational':
      return 'up'
    case 'major_outage':
      return 'down'
    default:
      return 'issues'
  }
}

/** Roughly how wide `text` sets at 11px in the badge's sans-serif face. */
function textWidth(text: string): number {
  let width = 0
  for (const ch of text) {
    if (/[iIl.,:;|!'·]/.test(ch)) width += 3.5
    else if (ch === ' ') width += 3.9
    else if (/[mwMW%]/.test(ch)) width += 10
    else if (/[A-Z0-9]/.test(ch)) width += 7.5
    else if (/[a-z]/.test(ch)) width += 6.5
    else width += 11
  }
  return Math.ceil(width)
}

function escapeXml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

const PAD = 6
const HEIGHT = 20

export interface StatusBadgeInput {
  /** What the badge is about: "status", or a monitor's Name on status page. */
  label: string
  state: StatusBadgeState
  /** Uptime over the asked range, 0-100; null leaves it off. */
  uptimePct: number | null
}

/** The badge as an SVG document, with its words as the image's accessible name. */
export function renderStatusBadge({ label, state, uptimePct }: StatusBadgeInput): string {
  const pct = uptimePct === null ? null : `${uptimePct.toFixed(2)}%`
  const value = pct === null ? STATE_WORD[state] : `${STATE_WORD[state]} · ${pct}`
  const spoken = `${label}: ${STATE_WORD[state]}${pct === null ? '' : `, ${pct} uptime`}`

  const labelWidth = textWidth(label) + PAD * 2
  const valueWidth = textWidth(value) + PAD * 2
  const width = labelWidth + valueWidth
  const fill = STATE_FILL[state]
  const text = (x: number, w: number, content: string) =>
    `<text x="${x}" y="14" textLength="${w - PAD * 2}" lengthAdjust="spacingAndGlyphs">${escapeXml(content)}</text>`

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${HEIGHT}" viewBox="0 0 ${width} ${HEIGHT}" role="img" aria-label="${escapeXml(spoken)}">`,
    `<title>${escapeXml(spoken)}</title>`,
    `<clipPath id="r"><rect width="${width}" height="${HEIGHT}" rx="3"/></clipPath>`,
    `<g clip-path="url(#r)">`,
    `<rect width="${labelWidth}" height="${HEIGHT}" fill="${LABEL_FILL}"/>`,
    `<rect x="${labelWidth}" width="${valueWidth}" height="${HEIGHT}" fill="${fill}" data-state-fill="${fill}"/>`,
    `</g>`,
    `<g fill="#fff" font-family="Verdana,DejaVu Sans,Geneva,sans-serif" font-size="11" aria-hidden="true">`,
    text(PAD, labelWidth, label),
    text(labelWidth + PAD, valueWidth, value),
    `</g>`,
    `</svg>`,
  ].join('')
}
