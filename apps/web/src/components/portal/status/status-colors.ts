/**
 * Fixed semantic colors + labels for the public Status page.
 *
 * These are intentionally NOT theme `--primary` tokens: workspace brands
 * recolor `--primary`, but incident severity needs to read the same way on
 * every workspace (emerald=ok, amber=degraded, orange=partial, red=major,
 * blue=maintenance) — mirroring the approved mockup's fixed status ramp.
 *
 * Every text pairing meets WCAG AA for small text (4.5:1) in both themes, and
 * every uptime bar colour reaches 3:1 against the page:
 * `text` is a 700 shade on light surfaces and its soft chip (400 in dark
 * mode), and `solid` names its own foreground, since white only clears 4.5:1
 * on the darker fills (amber keeps its yellow and takes dark text instead).
 */
import type {
  StatusComponentStatus,
  StatusIncidentImpact,
  StatusIncidentStatus,
  StatusMaintenanceStatus,
} from '@/lib/server/domains/status'

export type LifecycleStatus = StatusIncidentStatus | StatusMaintenanceStatus

export interface StatusColorStyle {
  /** Tailwind class for a solid dot (`bg-*-500`). */
  dot: string
  /** Tailwind classes for an uptime bar's day: a 600 shade in light mode, so
   *  the bar reaches 3:1 against the page as a graphic must (WCAG 1.4.11). */
  bar: string
  /** Tailwind class for text (`text-*-700 dark:text-*-400`), on the page or
   *  on its `soft` chip. */
  text: string
  /** Tailwind class for a soft background chip (`bg-*-500/10`). */
  soft: string
  /** Tailwind classes for a solid banner surface and the text on it (the
   *  status/incident header bar). Render text on it in that color at full
   *  strength: a translucent white drops below 4.5:1. */
  solid: string
  /** Raw hex, for the admin palette (`status-admin-colors.ts`) and inline styles. */
  hex: string
}

interface I18nLabel {
  id: string
  defaultMessage: string
}

const emerald: StatusColorStyle = {
  dot: 'bg-emerald-500',
  bar: 'bg-emerald-600 dark:bg-emerald-500',
  text: 'text-emerald-700 dark:text-emerald-400',
  soft: 'bg-emerald-500/10',
  solid: 'bg-emerald-700 text-white',
  hex: '#10b981',
}
const amber: StatusColorStyle = {
  dot: 'bg-amber-500',
  bar: 'bg-amber-600 dark:bg-amber-500',
  text: 'text-amber-700 dark:text-amber-400',
  soft: 'bg-amber-500/10',
  solid: 'bg-amber-400 text-amber-950',
  hex: '#f59e0b',
}
const orange: StatusColorStyle = {
  dot: 'bg-orange-500',
  bar: 'bg-orange-600 dark:bg-orange-500',
  text: 'text-orange-700 dark:text-orange-400',
  soft: 'bg-orange-500/10',
  solid: 'bg-orange-700 text-white',
  hex: '#f97316',
}
const red: StatusColorStyle = {
  dot: 'bg-red-500',
  bar: 'bg-red-600 dark:bg-red-500',
  text: 'text-red-700 dark:text-red-400',
  soft: 'bg-red-500/10',
  solid: 'bg-red-600 text-white',
  hex: '#ef4444',
}
const blue: StatusColorStyle = {
  dot: 'bg-blue-500',
  bar: 'bg-blue-600 dark:bg-blue-500',
  text: 'text-blue-700 dark:text-blue-400',
  soft: 'bg-blue-500/10',
  solid: 'bg-blue-600 text-white',
  hex: '#3b82f6',
}
const gray: StatusColorStyle = {
  dot: 'bg-muted-foreground/50',
  bar: 'bg-muted-foreground/50',
  text: 'text-muted-foreground',
  soft: 'bg-muted/60',
  solid: 'bg-slate-600 text-white',
  hex: '#94a3b8',
}

export const COMPONENT_STATUS_STYLE: Record<StatusComponentStatus, StatusColorStyle> = {
  operational: emerald,
  degraded_performance: amber,
  partial_outage: orange,
  major_outage: red,
  under_maintenance: blue,
}

export const COMPONENT_STATUS_LABEL: Record<StatusComponentStatus, I18nLabel> = {
  operational: { id: 'portal.status.componentStatus.operational', defaultMessage: 'Operational' },
  degraded_performance: {
    id: 'portal.status.componentStatus.degradedPerformance',
    defaultMessage: 'Degraded performance',
  },
  partial_outage: {
    id: 'portal.status.componentStatus.partialOutage',
    defaultMessage: 'Partial outage',
  },
  major_outage: { id: 'portal.status.componentStatus.majorOutage', defaultMessage: 'Major outage' },
  under_maintenance: {
    id: 'portal.status.componentStatus.underMaintenance',
    defaultMessage: 'Under maintenance',
  },
}

/** Headline copy for the hero banner, keyed by the page's top-level status. */
export const HERO_HEADLINE: Record<StatusComponentStatus, I18nLabel> = {
  operational: {
    id: 'portal.status.hero.operational',
    defaultMessage: 'All systems operational',
  },
  degraded_performance: {
    id: 'portal.status.hero.degradedPerformance',
    defaultMessage: 'Partially degraded service',
  },
  partial_outage: {
    id: 'portal.status.hero.partialOutage',
    defaultMessage: 'Partial system outage',
  },
  major_outage: {
    id: 'portal.status.hero.majorOutage',
    defaultMessage: 'Major system outage',
  },
  under_maintenance: {
    id: 'portal.status.hero.underMaintenance',
    defaultMessage: 'Scheduled maintenance in progress',
  },
}

export const IMPACT_STYLE: Record<StatusIncidentImpact, StatusColorStyle> = {
  none: gray,
  minor: amber,
  major: orange,
  critical: red,
  maintenance: blue,
}

export const IMPACT_LABEL: Record<StatusIncidentImpact, I18nLabel> = {
  none: { id: 'portal.status.impact.none', defaultMessage: 'No impact' },
  minor: { id: 'portal.status.impact.minor', defaultMessage: 'Minor impact' },
  major: { id: 'portal.status.impact.major', defaultMessage: 'Major impact' },
  critical: { id: 'portal.status.impact.critical', defaultMessage: 'Critical impact' },
  maintenance: { id: 'portal.status.impact.maintenance', defaultMessage: 'Maintenance' },
}

export const LIFECYCLE_STYLE: Record<LifecycleStatus, StatusColorStyle> = {
  investigating: red,
  identified: orange,
  monitoring: amber,
  resolved: emerald,
  scheduled: blue,
  in_progress: blue,
  verifying: blue,
  completed: emerald,
}

export const LIFECYCLE_LABEL: Record<LifecycleStatus, I18nLabel> = {
  investigating: { id: 'portal.status.lifecycle.investigating', defaultMessage: 'Investigating' },
  identified: { id: 'portal.status.lifecycle.identified', defaultMessage: 'Identified' },
  monitoring: { id: 'portal.status.lifecycle.monitoring', defaultMessage: 'Monitoring' },
  resolved: { id: 'portal.status.lifecycle.resolved', defaultMessage: 'Resolved' },
  scheduled: { id: 'portal.status.lifecycle.scheduled', defaultMessage: 'Scheduled' },
  in_progress: { id: 'portal.status.lifecycle.inProgress', defaultMessage: 'In progress' },
  verifying: { id: 'portal.status.lifecycle.verifying', defaultMessage: 'Verifying' },
  completed: { id: 'portal.status.lifecycle.completed', defaultMessage: 'Completed' },
}

/** Severity order for "worst status wins" roll-ups (component group headers).
 *  Mirrors `deriveTopLevelStatus` in `domains/status/status.calc.ts`: maintenance
 *  ranks below the three outage severities. Duplicated locally (small, pure)
 *  rather than imported, so this client module has zero runtime dependency on
 *  server code — only the `import type` above, which the bundler erases. */
const SEVERITY_ORDER: readonly StatusComponentStatus[] = [
  'operational',
  'under_maintenance',
  'degraded_performance',
  'partial_outage',
  'major_outage',
]

export function worstComponentStatus(statuses: StatusComponentStatus[]): StatusComponentStatus {
  let worstRank = 0
  for (const status of statuses) {
    const rank = SEVERITY_ORDER.indexOf(status)
    if (rank > worstRank) worstRank = rank
  }
  return SEVERITY_ORDER[worstRank]
}
