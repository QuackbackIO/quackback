import { resource } from './resource'
import {
  dashboardQuery,
  visitorQuery,
  reportQuery,
  attributeReportQuery,
} from '../analytics-contract'
import { z } from 'zod'

const n = z.number(),
  maybe = n.nullable(),
  s = z.string(),
  object = z.record(s, z.unknown()),
  list = z.array(object)
const timing = z.object({ days: list, medianMinutes: maybe })
const summary = z.object({ total: n, delta: n })
const feedback = z.object({
  summary: z.object({ posts: summary, votes: summary, postComments: summary, users: summary }),
  dailyStats: z.array(z.object({ date: s, posts: n, votes: n, comments: n, users: n })),
  statusDistribution: list,
  resolutionRate: n,
  medianResolutionDays: maybe,
  followers: n,
  newLeads: summary,
  boardBreakdown: z.array(z.object({ board: s, count: n })),
  topPosts: list,
  topContributors: list,
  contributorCount: n,
  activeUsers: n,
  verifiedRate: n,
  signupsBySource: list,
  changelog: z.object({ totalViews: n, publishedCount: n, publishedInPeriod: n, topEntries: list }),
  computedAt: s.nullable(),
  redacted: z.array(s),
})
const dashboard = feedback.extend({
  csat: object,
  conversationVolume: object,
  firstResponse: timing.extend({ responded: n }),
  responseDistribution: object,
  timeToClose: timing.extend({ closed: n }),
  teammatePerformance: list,
})
const metric = z.object({ current: n, delta: maybe })
const visitors = z.object({
  enabled: z.boolean(),
  uniqueVisitors: metric,
  pageviews: metric,
  visits: metric,
  dailyStats: list,
  top: z.record(s, list),
  computedAt: s.nullable(),
})
const clock = z.object({ met: n, breached: n, rate: maybe })
const support = z.object({
  sla: z.object({
    firstResponse: clock,
    nextResponse: clock,
    resolution: clock,
    timeToResolve: clock,
  }),
  slaByPolicy: list,
  slaHeatmap: list,
  slaTimeAfterMiss: object,
  workflows: list,
})
const agent = z.object({
  involvements: n,
  conversations: n,
  involvementRate: n,
  resolvedConfirmed: n,
  resolvedAssumed: n,
  resolutionRate: n,
  handedOff: n,
  systemErrors: n,
  escalationRate: n,
  pending: n,
  actionsTaken: n,
  dailyTrend: list,
  csat: object,
})
const tools = z.array(
  z.object({
    toolName: s,
    succeeded: n,
    failed: n,
    denied: n,
    skippedDuplicate: n,
    successRate: maybe,
    avgLatencyMs: maybe,
  })
)
const copilot = z.object({
  totalQuestions: n,
  totalTransforms: n,
  transformsByKind: list,
  totalSummaries: n,
  actionsProposed: n,
  actionsApproved: n,
  actionsRejected: n,
  actionsExpired: n,
  approvalRate: maybe,
  answersInserted: n,
  transformsInserted: n,
  summariesInserted: n,
  totalInserted: n,
  insertedReplies: n,
  insertedNotes: n,
  insertRate: maybe,
  feedbackUp: n,
  feedbackDown: n,
  feedbackDownWithReason: n,
  perTeammate: list,
  topCitedSources: list,
  redacted: z.array(s),
})
const attributes = z.object({ unset: n, values: z.array(z.object({ value: s, count: n })) })

resource('/analytics/dashboard', 'Analytics', {
  get: {
    summary: 'Read the workspace analytics dashboard',
    description: 'Defaults to the last 30 days. Redacted lists are marked in the response.',
    query: dashboardQuery,
    data: dashboard,
  },
})
resource('/analytics/feedback', 'Analytics', {
  get: {
    summary: 'Report on feedback, engagement, subscribers and changelog views',
    description: 'Defaults to the last 30 days. Redacted lists are marked in the response.',
    query: dashboardQuery,
    data: feedback,
  },
})
resource('/analytics/visitors', 'Analytics', {
  get: {
    summary: 'View traffic and top referrers by visitor surface',
    description: 'Defaults to the last 30 days. ',
    query: visitorQuery,
    data: visitors,
  },
})
resource('/analytics/support', 'Analytics', {
  get: {
    summary: 'Report on SLA attainment, breaches and workflow effectiveness',
    description:
      'Choose a period or a half-open [from,to) window up to 366 days. Defaults to the last 30 days. ',
    query: reportQuery,
    data: support,
  },
})
resource('/analytics/agent', 'Analytics', {
  get: {
    summary: 'Review AI Agent involvement, resolutions, escalations and satisfaction',
    description:
      'Choose a period or a half-open [from,to) window up to 366 days. Defaults to the last 30 days. ',
    query: reportQuery,
    data: agent,
  },
})
resource('/analytics/tools', 'Analytics', {
  get: {
    summary: 'Compare AI Agent tool outcomes and latency',
    description:
      'Choose a period or a half-open [from,to) window up to 366 days. Defaults to the last 30 days. ',
    query: reportQuery,
    data: tools,
  },
})
resource('/analytics/copilot', 'Analytics', {
  get: {
    summary: 'Report on Copilot usage, approval and answer insertion',
    description:
      'Choose a period or a half-open [from,to) window up to 366 days. Defaults to the last 30 days. Redacted lists are marked in the response.',
    query: reportQuery,
    data: copilot,
  },
})
resource('/analytics/attributes', 'Analytics', {
  get: {
    summary: 'Count visible conversations by stored attribute value',
    description:
      'Requires analytics and conversation access. Choose an active attribute and a period or half-open [from,to) window of up to 366 days. Defaults to the last 30 days. Unknown or archived attributes return 404. More than 200 distinct values returns 400 VALIDATION_ERROR with error.details.reason ATTRIBUTE_VALUE_LIMIT and error.details.limit. Narrow the range and try again.',
    query: attributeReportQuery,
    data: attributes,
  },
})
