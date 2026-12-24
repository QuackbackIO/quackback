/**
 * Settings > SLA: the targets' names and a policy's targets in one line, in
 * the teammate's language. Durations are worded by the browser's own unit
 * data ("4 h", "3 Tg.").
 */
import { defineMessages, type IntlShape, type MessageDescriptor } from 'react-intl'

export const TARGET_KEYS = [
  'firstResponseTargetSecs',
  'nextResponseTargetSecs',
  'timeToCloseTargetSecs',
  'timeToResolveTargetSecs',
] as const
export type TargetKey = (typeof TARGET_KEYS)[number]

export const TARGET_LABELS = defineMessages({
  firstResponseTargetSecs: {
    id: 'admin.settings.sla.target.firstResponse',
    defaultMessage: 'First response',
  },
  nextResponseTargetSecs: {
    id: 'admin.settings.sla.target.nextResponse',
    defaultMessage: 'Next response',
  },
  timeToCloseTargetSecs: {
    id: 'admin.settings.sla.target.timeToClose',
    defaultMessage: 'Time to close',
  },
  timeToResolveTargetSecs: {
    id: 'admin.settings.sla.target.timeToResolve',
    defaultMessage: 'Time to resolve',
  },
})

const SUMMARY_PARTS: Record<TargetKey, MessageDescriptor> = {
  firstResponseTargetSecs: {
    id: 'admin.settings.sla.summary.firstResponse',
    defaultMessage: 'First response {duration}',
  },
  nextResponseTargetSecs: {
    id: 'admin.settings.sla.summary.nextResponse',
    defaultMessage: 'Next response {duration}',
  },
  timeToCloseTargetSecs: {
    id: 'admin.settings.sla.summary.close',
    defaultMessage: 'Close {duration}',
  },
  timeToResolveTargetSecs: {
    id: 'admin.settings.sla.summary.resolve',
    defaultMessage: 'Resolve {duration}',
  },
}

/** A target in its largest exact unit: "4 h", "3 d", "90 min". */
export function formatTarget(intl: IntlShape, secs: number): string {
  const [value, unit] =
    secs % 86400 === 0
      ? [secs / 86400, 'day']
      : secs % 3600 === 0
        ? [secs / 3600, 'hour']
        : [Math.max(1, Math.round(secs / 60)), 'minute']
  return intl.formatNumber(value, { style: 'unit', unit, unitDisplay: 'narrow' })
}

/** The set targets of a policy in one line, or that it has none. */
export function targetsSummary(
  intl: IntlShape,
  policy: Partial<Record<TargetKey, number | null>>
): string {
  const parts = TARGET_KEYS.flatMap((key) => {
    const secs = policy[key]
    return secs
      ? [intl.formatMessage(SUMMARY_PARTS[key], { duration: formatTarget(intl, secs) })]
      : []
  })
  return parts.length > 0
    ? parts.join(' · ')
    : intl.formatMessage({ id: 'admin.settings.sla.summary.none', defaultMessage: 'No targets' })
}

// ── Duration targets: integer + unit, stored as seconds ─────────────────────

export type DurationUnit = 'm' | 'h' | 'd'
export const UNIT_SECS: Record<DurationUnit, number> = { m: 60, h: 3600, d: 86400 }
export const UNIT_LABELS = defineMessages({
  m: { id: 'admin.settings.sla.editor.minutes', defaultMessage: 'minutes' },
  h: { id: 'admin.settings.sla.editor.hours', defaultMessage: 'hours' },
  d: { id: 'admin.settings.sla.editor.days', defaultMessage: 'days' },
})

export interface DurationDraft {
  value: string
  unit: DurationUnit
}

/** Seconds → the largest exact unit, for editing ("14400" → 4 h). */
export function toDraft(secs: number | null): DurationDraft {
  if (!secs) return { value: '', unit: 'h' }
  if (secs % 86400 === 0) return { value: String(secs / 86400), unit: 'd' }
  if (secs % 3600 === 0) return { value: String(secs / 3600), unit: 'h' }
  return { value: String(Math.max(1, Math.round(secs / 60))), unit: 'm' }
}

/** Draft → seconds; null = unset, undefined = invalid input. */
export function toSecs(draft: DurationDraft): number | null | undefined {
  const raw = draft.value.trim()
  if (raw === '') return null
  const n = Number(raw)
  if (!Number.isInteger(n) || n <= 0) return undefined
  return n * UNIT_SECS[draft.unit]
}

/** The one refusal an edit meets: a target removed once set. */
export const NO_REMOVAL = {
  id: 'admin.settings.sla.editor.noRemoval',
  defaultMessage: 'Targets can be changed but not removed once set',
}
