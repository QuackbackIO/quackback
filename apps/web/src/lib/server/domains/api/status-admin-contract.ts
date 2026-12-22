import { z } from 'zod'
import { isValidTypeId } from '@quackback/ids'
import { isStorableDate } from './date-input'

const name = z.string().trim().min(1).max(200)
const impact = z.enum(['none', 'minor', 'major', 'critical', 'maintenance']).optional()
const service = z.string().refine((id) => isValidTypeId(id, 'status_component'))
const unique = (list: string[]) => new Set(list).size === list.length
const componentIds = z.array(service).max(500).refine(unique)
const group = z.string().refine((id) => isValidTypeId(id, 'status_group'))
const nonempty = (v: object) => Object.keys(v).length > 0

export const groupCreate = z.strictObject({
  name,
  collapsed: z.boolean().optional(),
  shareIncident: z.boolean().optional(),
})
export const groupPatch = groupCreate.partial().refine(nonempty)
export const groupOrder = z.strictObject({
  groupIds: z.array(group).min(1).max(500).refine(unique),
})
export const monitorOrder = z.strictObject({ monitorIds: componentIds.min(1) })
export const templateCreate = z.strictObject({
  name,
  title: name,
  body: z.string().trim().min(1).max(50000),
  impact,
  componentIds: componentIds.optional(),
})
export const templatePatch = templateCreate.partial().refine(nonempty)
export const draftPatch = z.strictObject({ title: name, body: z.string().trim().min(1).max(5000) })
export const uptimeQuery = z.strictObject({
  days: z.coerce.number().int().min(1).max(365).default(30),
})
export const resetHistory = z.strictObject({
  workspaceId: z.string().refine((v) => isValidTypeId(v, 'workspace')),
})
const time = z.iso
  .datetime({ offset: true })
  .refine((v) => isStorableDate(new Date(v)))
  .nullish()
const componentStatus = z.enum([
  'operational',
  'degraded_performance',
  'partial_outage',
  'major_outage',
  'under_maintenance',
])
export const incidentPatch = z
  .strictObject({
    title: name.optional(),
    impact,
    impactOverride: z.boolean().optional(),
    affectedComponents: z
      .array(z.strictObject({ componentId: service, componentStatus }))
      .min(1)
      .max(500)
      .refine((rows) => unique(rows.map((row) => row.componentId)))
      .optional(),
    scheduledStartAt: time,
    scheduledEndAt: time,
    autoStart: z.boolean().optional(),
    autoComplete: z.boolean().optional(),
  })
  .refine(nonempty)
