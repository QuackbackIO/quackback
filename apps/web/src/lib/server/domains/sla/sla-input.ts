import { z } from 'zod'
// A duration target in seconds; null = that clock is untracked. Capped at a
// year — beyond that a target stops being an SLA.
const targetSecs = z
  .number()
  .int()
  .positive()
  .max(365 * 86400)
  .nullable()
const nameSchema = z.string().trim().min(1).max(120)
const scheduleIdSchema = z.string().nullable()

export const createSchema = z
  .strictObject({
    name: nameSchema,
    firstResponseTargetSecs: targetSecs.optional(),
    nextResponseTargetSecs: targetSecs.optional(),
    timeToCloseTargetSecs: targetSecs.optional(),
    timeToResolveTargetSecs: targetSecs.optional(),
    pauseOnSnooze: z.boolean().optional(),
    pauseOnPending: z.boolean().optional(),
    officeHoursScheduleId: scheduleIdSchema.optional(),
  })
  .refine(
    (d) =>
      [
        d.firstResponseTargetSecs,
        d.nextResponseTargetSecs,
        d.timeToCloseTargetSecs,
        d.timeToResolveTargetSecs,
      ].some((v) => v != null),
    { message: 'Set at least one target' }
  )

export const updateSchema = z.strictObject({
  id: z.string(),
  name: nameSchema.optional(),
  firstResponseTargetSecs: targetSecs.optional(),
  nextResponseTargetSecs: targetSecs.optional(),
  timeToCloseTargetSecs: targetSecs.optional(),
  timeToResolveTargetSecs: targetSecs.optional(),
  pauseOnSnooze: z.boolean().optional(),
  pauseOnPending: z.boolean().optional(),
  officeHoursScheduleId: scheduleIdSchema.optional(),
})
