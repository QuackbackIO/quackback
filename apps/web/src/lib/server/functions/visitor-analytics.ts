import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import { requireAuth } from './auth-helpers'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { visitorReport } from '@/lib/server/domains/analytics/visitor-report'
export type { MetricTotal } from '@/lib/server/domains/analytics/visitor-report'
export const getVisitorAnalyticsData = createServerFn({ method: 'GET' })
  .validator(
    z.object({
      period: z.enum(['7d', '30d', '90d', '12m']),
      surface: z.enum(['all', 'portal', 'widget']).optional().default('all'),
    })
  )
  .handler(async ({ data: { period, surface } }) => {
    await requireAuth({ permission: PERMISSIONS.ANALYTICS_VIEW })

    return visitorReport(period, surface)
  })

export type VisitorAnalyticsData = Awaited<ReturnType<typeof getVisitorAnalyticsData>>
