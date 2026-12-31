/**
 * Maintenance windows: a schedule (with an optional repeat) when checks on a
 * set of monitors are expected to fail. While a window runs its monitors
 * confirm no Down and send no alert. A window posted on the status page
 * shows each occurrence as scheduled maintenance; a silent one is never
 * public.
 */
import 'zod-openapi'
import { z } from 'zod'
import { registerPath, TypeIdSchema, createItemResponseSchema } from '../openapi'
import {
  NullableTimestampSchema,
  NotFoundErrorSchema,
  TimestampSchema,
  UnauthorizedErrorSchema,
  ValidationErrorSchema,
} from './common'
import { ForbiddenErrorSchema } from './errors'

const REPEATS = ['none', 'daily', 'weekly', 'monthly'] as const

const fields = {
  title: z.string().meta({ description: 'What visitors read', example: 'Database patching' }),
  message: z.string().meta({
    description: 'The message to visitors on a posted window. Required while posting is on.',
    example: 'Checkout may be slow for a few minutes.',
  }),
  monitorIds: z
    .array(TypeIdSchema)
    .meta({ description: 'The monitors it holds (status_component_...)' }),
  postOnStatusPage: z.boolean().meta({
    description:
      'Show each occurrence under Scheduled maintenance and email subscribers once, when first saved with this on. Off, the window only silences checks and alerts.',
  }),
  startsOn: z.string().meta({ description: 'First date, YYYY-MM-DD', example: '2026-12-06' }),
  startTime: z.string().meta({ description: 'Local start time, HH:MM', example: '02:00' }),
  timezone: z.string().meta({ description: 'IANA timezone', example: 'Europe/London' }),
  durationMinutes: z.number().int().meta({
    description: 'Minutes; at most 1440 for a daily or weekly window, 10080 otherwise',
    example: 30,
  }),
  repeat: z.enum(REPEATS).meta({
    description: 'none, daily, weekly (on repeatDays) or monthly (on the first date day)',
  }),
  repeatDays: z.array(z.number().int().min(0).max(6)).meta({
    description: 'Weekdays a weekly window runs on, 0 = Sunday; empty: the first date weekday',
  }),
}

const MaintenanceWindowSchema = z
  .object({
    id: TypeIdSchema.meta({ example: 'status_window_01h455vb4pex5vsknk084sn02q' }),
    ...fields,
    paused: z.boolean(),
    state: z.enum(['in_progress', 'upcoming', 'paused', 'past']),
    nextStartAt: NullableTimestampSchema.meta({
      description: 'The occurrence running or next to start; null once there are no more',
    }),
    nextEndAt: NullableTimestampSchema,
    lastEndedAt: NullableTimestampSchema,
    incidentId: z
      .string()
      .nullable()
      .meta({ description: "The posted occurrence's maintenance incident" }),
    createdAt: TimestampSchema,
    updatedAt: TimestampSchema,
  })
  .meta({ description: 'A maintenance window' })

const windowParam = [
  {
    name: 'windowId',
    in: 'path' as const,
    required: true,
    schema: { type: 'string' as const },
    description: 'Maintenance window ID (status_window_...)',
  },
]

const errors = {
  400: {
    description: 'Invalid body or schedule',
    content: { 'application/json': { schema: ValidationErrorSchema } },
  },
  401: {
    description: 'Unauthorized',
    content: { 'application/json': { schema: UnauthorizedErrorSchema } },
  },
  403: {
    description: "The key's creator lacks the status_page.publish permission",
    content: { 'application/json': { schema: ForbiddenErrorSchema } },
  },
  404: {
    description: 'Maintenance window not found',
    content: { 'application/json': { schema: NotFoundErrorSchema } },
  },
}

const REQUIRES = ' Requires the status_page.publish permission.'

const itemResponse = (description: string) => ({
  description,
  content: {
    'application/json': {
      schema: createItemResponseSchema(MaintenanceWindowSchema, description),
    },
  },
})

registerPath('/status/maintenance-windows', {
  get: {
    tags: ['Status'],
    summary: 'List maintenance windows',
    description: `Every window, soonest occurrence first, then past ones.${REQUIRES}`,
    responses: {
      200: {
        description: 'Maintenance windows',
        content: {
          'application/json': {
            schema: z.object({ data: z.array(MaintenanceWindowSchema) }),
          },
        },
      },
      401: errors[401],
      403: errors[403],
    },
  },
  post: {
    tags: ['Status'],
    summary: 'Create a maintenance window',
    description: `Schedules a window. Its first occurrence must not have ended. With postOnStatusPage on (the default) it is shown on the status page and subscribers are emailed now, once; later occurrences email nobody.${REQUIRES}`,
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: z.object({
            ...fields,
            message: fields.message.optional(),
            postOnStatusPage: fields.postOnStatusPage.optional(),
            timezone: fields.timezone.optional(),
            repeat: fields.repeat.optional(),
            repeatDays: fields.repeatDays.optional(),
          }),
        },
      },
    },
    responses: { 201: itemResponse('Created'), ...errors },
  },
})

registerPath('/status/maintenance-windows/{windowId}', {
  get: {
    tags: ['Status'],
    summary: 'Get a maintenance window',
    description: `One window.${REQUIRES}`,
    parameters: windowParam,
    responses: {
      200: itemResponse('The window'),
      401: errors[401],
      403: errors[403],
      404: errors[404],
    },
  },
  patch: {
    tags: ['Status'],
    summary: 'Update a maintenance window',
    description: `Edit any field. A changed schedule moves the window to its first occurrence not yet ended. Set paused to pause (it holds and posts nothing) or resume it. Edits never email subscribers.${REQUIRES}`,
    parameters: windowParam,
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: z.object({ ...fields, paused: z.boolean() }).partial(),
        },
      },
    },
    responses: { 200: itemResponse('Updated'), ...errors },
  },
  delete: {
    tags: ['Status'],
    summary: 'Delete a maintenance window',
    description: `Deletes the window. Its occurrence's maintenance incident, unless already completed, is removed from the status page.${REQUIRES}`,
    parameters: windowParam,
    responses: {
      204: { description: 'Deleted' },
      401: errors[401],
      403: errors[403],
      404: errors[404],
    },
  },
})
