import type { z } from 'zod'
import { ValidationError } from '@/lib/shared/errors'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { dashboardForViewer } from '../analytics/dashboard-access'
import { visitorReport } from '../analytics/visitor-report'
import { supportReport } from '../analytics/support-report'
import { getQuinnPerformance } from '../analytics/quinn-performance'
import { getQuinnToolMetrics } from '../analytics/quinn-tools'
import { getCopilotUsageMetrics } from '../analytics/copilot-usage'
import { attributeValueBreakdown } from '../conversation-attributes/attribute-reporting'
import {
  dashboardQuery,
  visitorQuery,
  reportQuery,
  attributeReportQuery,
} from './analytics-contract'
import { apiScopeHeld, type ApiAuthContext } from './auth'
import { serviceActorFromApiAuth } from './service-actor'
import { validatedQuery } from './query'
import { isStorableDate } from './date-input'

export function reportWindow({ from, to, period }: z.infer<typeof reportQuery>, now = new Date()) {
  if (from === undefined && to === undefined) {
    const days = { '7d': 7, '30d': 30, '90d': 90, '12m': 365 }[period ?? '30d']
    return [new Date(now.getTime() - days * 86400000), now] as const
  }
  if (period || !from || !to)
    throw new ValidationError('VALIDATION_ERROR', 'Choose a period or supply both from and to')
  const a = new Date(from),
    b = new Date(to)
  if (
    !isStorableDate(a) ||
    !isStorableDate(b) ||
    a >= b ||
    b.getTime() - a.getTime() > 366 * 86400000
  )
    throw new ValidationError('VALIDATION_ERROR', 'Choose a positive report window up to 366 days')
  return [a, b] as const
}

export async function dashboard(auth: ApiAuthContext, url: URL) {
  return dashboardForViewer(validatedQuery(url, dashboardQuery).period ?? '30d', auth.permissions)
}
export async function feedback(auth: ApiAuthContext, url: URL) {
  const {
    summary,
    dailyStats,
    statusDistribution,
    resolutionRate,
    medianResolutionDays,
    followers,
    newLeads,
    boardBreakdown,
    topPosts,
    topContributors,
    contributorCount,
    activeUsers,
    verifiedRate,
    signupsBySource,
    changelog,
    computedAt,
    redacted,
  } = await dashboard(auth, url)
  return {
    summary,
    dailyStats,
    statusDistribution,
    resolutionRate,
    medianResolutionDays,
    followers,
    newLeads,
    boardBreakdown,
    topPosts,
    topContributors,
    contributorCount,
    activeUsers,
    verifiedRate,
    signupsBySource,
    changelog,
    computedAt,
    redacted,
  }
}
export async function visitors(url: URL) {
  const { period, surface } = validatedQuery(url, visitorQuery)
  return visitorReport(period ?? '30d', surface ?? 'all')
}
const range = (url: URL) => reportWindow(validatedQuery(url, reportQuery))
export const support = (url: URL) => supportReport(...range(url))
export const agent = (url: URL) => getQuinnPerformance(...range(url))
export const tools = (url: URL) => getQuinnToolMetrics(...range(url))
export async function copilot(auth: ApiAuthContext, url: URL) {
  const result = await getCopilotUsageMetrics(...range(url))
  const sources =
    auth.permissions.has(PERMISSIONS.HELP_CENTER_MANAGE) && apiScopeHeld(auth, 'read:article')
  return {
    ...result,
    topCitedSources: sources ? result.topCitedSources : [],
    redacted: sources ? [] : ['topCitedSources'],
  }
}
export function attributes(auth: ApiAuthContext, url: URL) {
  const filters = validatedQuery(url, attributeReportQuery)
  return attributeValueBreakdown(
    filters.key,
    ...reportWindow(filters),
    serviceActorFromApiAuth(auth)
  )
}
