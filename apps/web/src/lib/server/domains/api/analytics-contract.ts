import { z } from 'zod'

const period = z
  .enum(['7d', '30d', '90d', '12m'])
  .optional()
  .meta({ description: 'Reporting period, default 30d' })
export const dashboardQuery = z.strictObject({ period })
export const visitorQuery = dashboardQuery.extend({
  surface: z.enum(['all', 'portal', 'widget']).optional(),
})
export const reportQuery = z.strictObject({
  period,
  from: z.iso
    .datetime({ offset: true })
    .optional()
    .meta({ description: 'Inclusive timestamp, replaces period together with to' }),
  to: z.iso.datetime({ offset: true }).optional().meta({ description: 'Exclusive timestamp' }),
})
export const attributeReportQuery = reportQuery.extend({ key: z.string().trim().min(1).max(100) })
