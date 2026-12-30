/**
 * A monitor's downtimes and the person actions on them: Post, Post as past
 * incident, Snooze, Not an outage and its undo.
 */
import 'zod-openapi'
import { z } from 'zod'
import {
  registerPath,
  TypeIdSchema,
  createItemResponseSchema,
  createPaginatedResponseSchema,
} from '../openapi'
import {
  NullableTimestampSchema,
  NotFoundErrorSchema,
  TimestampSchema,
  UnauthorizedErrorSchema,
  ValidationErrorSchema,
  strictOffsetParameter,
} from './common'
import { cursorListErrors, ForbiddenErrorSchema } from './errors'

const DowntimeSchema = z
  .object({
    id: TypeIdSchema.meta({ example: 'status_downtime_01h455vb4pex5vsknk084sn02q' }),
    monitorId: TypeIdSchema,
    state: z.enum(['not_posted', 'posted', 'dismissed']).meta({
      description:
        'not_posted: held for a person; posted: on the status page; dismissed: Not an outage',
    }),
    startedAt: TimestampSchema.meta({ description: 'The first failed check' }),
    confirmedAt: NullableTimestampSchema.meta({ description: 'When Down was confirmed' }),
    endedAt: NullableTimestampSchema.meta({ description: 'When it ended; null while ongoing' }),
    endReason: z.enum(['recovered', 'check_changed', 'paused', 'deleted']).nullable(),
    rootCause: z.string().nullable(),
    postAt: NullableTimestampSchema.meta({
      description: 'When an ongoing Not posted incident posts with no person; null otherwise',
    }),
    snoozedUntil: NullableTimestampSchema,
    snoozedBy: z.string().nullable().meta({ description: 'Principal id' }),
    dismissedAt: NullableTimestampSchema,
    dismissedBy: z.string().nullable().meta({ description: 'Principal id' }),
    postedAt: NullableTimestampSchema,
    postedBy: z
      .string()
      .nullable()
      .meta({ description: 'Principal id; null on a posted incident that posted with no person' }),
    incidentId: z.string().nullable().meta({ description: 'The posted incident' }),
    postBlockedReason: z.string().nullable().meta({
      description: 'Why the unattended post guard last held it back',
    }),
    draftTitle: z
      .string()
      .nullable()
      .meta({ description: 'The title it posts with. Never public before Post.' }),
    draftBody: z.string().nullable(),
  })
  .meta({ description: "A monitor's confirmed Down: Not posted, posted or dismissed" })

/** A person's action on a downtime that was refused, with what the code needs said. */
export const DowntimeRefusalSchema = z
  .object({
    error: z.object({
      code: z.enum([
        'ALREADY_POSTED',
        'DISMISSED',
        'RECOVERED',
        'NOT_RECOVERED',
        'NOT_DISMISSED',
        'HIDDEN',
        'BLOCKED',
        'HELD',
      ]),
      message: z.string(),
      details: z
        .object({
          postedAt: NullableTimestampSchema.optional().meta({
            description: 'ALREADY_POSTED: when it posted',
          }),
          reason: z.string().optional().meta({
            description:
              'BLOCKED and HELD: why it does not post, such as never_up, not_verifiable, paused or config_changed',
          }),
          postAt: NullableTimestampSchema.optional().meta({
            description: 'BLOCKED: when it still posts with no person, if it does',
          }),
        })
        .optional(),
    }),
  })
  .meta({
    description:
      'ALREADY_POSTED (with postedAt), DISMISSED (undo Not an outage first), RECOVERED (post it as a past incident), NOT_RECOVERED (still down: post it), NOT_DISMISSED, HIDDEN (a hidden monitor has no status page line), BLOCKED (the unattended post guard held it back, with its reason and postAt), HELD (a Snooze on one that does not post by itself, with its reason)',
  })

const PostedSchema = z.object({
  incidentId: TypeIdSchema,
  emailed: z.boolean().meta({ description: 'Whether subscribers were emailed' }),
})

const downtimeParam = [
  {
    name: 'downtimeId',
    in: 'path' as const,
    required: true,
    schema: { type: 'string' as const },
    description: 'Downtime ID (status_downtime_...)',
  },
]

const errors = {
  400: {
    description: 'Invalid body or time',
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
    description: 'Downtime not found',
    content: { 'application/json': { schema: NotFoundErrorSchema } },
  },
  409: {
    description: 'Refused: see the code',
    content: { 'application/json': { schema: DowntimeRefusalSchema } },
  },
}

const REQUIRES = ' Requires the status_page.publish permission.'

registerPath('/status/monitors/{monitorId}/downtimes', {
  get: {
    tags: ['Status'],
    summary: "List a monitor's downtimes",
    description: `Every confirmed Down of the monitor, newest first: Not posted (with the draft it posts with), posted and dismissed. Hidden monitors included.${REQUIRES}`,
    parameters: [
      {
        name: 'monitorId',
        in: 'path',
        required: true,
        schema: { type: 'string' },
        description: 'Monitor ID (status_component_...)',
      },
      strictOffsetParameter,
      { name: 'cursor', in: 'query', schema: { type: 'string' } },
      { name: 'limit', in: 'query', schema: { type: 'integer', default: 20, maximum: 100 } },
    ],
    responses: {
      200: {
        description: "The monitor's downtimes",
        content: {
          'application/json': {
            schema: createPaginatedResponseSchema(DowntimeSchema, "The monitor's downtimes"),
          },
        },
      },
      400: cursorListErrors[400],
      401: errors[401],
      403: errors[403],
      404: { ...errors[404], description: 'Monitor not found' },
    },
  },
})

const notifyBody = (defaultOn: boolean) => ({
  required: false,
  content: {
    'application/json': {
      schema: z.object({
        notifySubscribers: z
          .boolean()
          .optional()
          .meta({
            description: `Email the monitor's subscribers. Defaults to ${defaultOn ? 'on' : 'off'}.`,
          }),
      }),
    },
  },
})

const postedResponse = (description: string) => ({
  200: {
    description,
    content: {
      'application/json': { schema: createItemResponseSchema(PostedSchema, description) },
    },
  },
  ...errors,
})

registerPath('/status/downtimes/{downtimeId}/post', {
  post: {
    tags: ['Status'],
    summary: 'Post a Not posted incident',
    description: `Publishes the monitor's ongoing Not posted incident under its drafted title, the way an automatic post does: through the unattended post guard (the monitor was up once since it was set up, the locations that confirmed the outage are trusted, a fresh check run now still fails), resolving itself on recovery, its email within the daily automatic email cap. A post the guard holds back is refused with BLOCKED, its \`reason\` (such as never_up, check_passed, source_unavailable, or scheduled while a person's Snooze or the minimum hold runs) and \`postAt\`. Nothing is posted or emailed then, but the request stands: unless the reason holds until a person acts (such as never_up, paused or config_changed), it is tried again each minute and posts by itself once the checks pass. A person can always post it from the admin. Posting twice, or after it posted on its own, is refused with ALREADY_POSTED.${REQUIRES}`,
    parameters: downtimeParam,
    requestBody: notifyBody(true),
    responses: postedResponse('Posted'),
  },
})

registerPath('/status/downtimes/{downtimeId}/past-incident', {
  post: {
    tags: ['Status'],
    summary: 'Post a recovered Not posted incident as a past incident',
    description: `Publishes a Not posted incident that already recovered as a resolved incident, dated from when it went Down to when it came back, through the unattended post guard: only a measured recovery of a monitor that was up before it went down, on the check it still has. Otherwise it is refused with BLOCKED and its \`reason\` (such as never_up, paused or config_changed). An email asked for counts against the daily automatic email cap. Refused while it is dismissed.${REQUIRES}`,
    parameters: downtimeParam,
    requestBody: notifyBody(false),
    responses: postedResponse('Posted as a past incident'),
  },
})

registerPath('/status/downtimes/{downtimeId}/snooze', {
  post: {
    tags: ['Status'],
    summary: 'Snooze a Not posted incident',
    description: `Moves when the Not posted incident posts with no person. It posts then if the monitor is still down. The time must be in the next 7 days. One that does not post by itself has no posting time to move: it is refused with HELD and its \`reason\`, and only a person can post it. That is a monitor never up since it was set up or its check changed (never_up), or one whose check type has no fresh check (not_verifiable), from the moment it goes down. A hold the guard tries again each minute, such as maintenance or a fresh check that could not run yet (not_checked), can still be snoozed. A hidden monitor is refused with HIDDEN.${REQUIRES}`,
    parameters: downtimeParam,
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: z.object({
            until: z
              .string()
              .meta({ description: 'ISO 8601 time', example: '2026-12-01T10:15:00Z' }),
          }),
        },
      },
    },
    responses: {
      200: {
        description: 'Snoozed',
        content: {
          'application/json': {
            schema: createItemResponseSchema(z.object({}), 'Confirmed downtime action'),
          },
        },
      },
      ...errors,
    },
  },
})

registerPath('/status/downtimes/{downtimeId}/dismiss', {
  post: {
    tags: ['Status'],
    summary: 'Mark a Not posted incident Not an outage',
    description: `Dismisses it: it never posts, and can't be posted as a past incident until the dismissal is undone. Dismissing twice is a no-op.${REQUIRES}`,
    parameters: downtimeParam,
    responses: {
      200: {
        description: 'Dismissed',
        content: {
          'application/json': {
            schema: createItemResponseSchema(z.object({}), 'Confirmed downtime action'),
          },
        },
      },
      ...errors,
    },
  },
  delete: {
    tags: ['Status'],
    summary: 'Undo Not an outage',
    description: `Makes a dismissed incident Not posted again. An ongoing one waits at least 5 minutes before it can post with no person.${REQUIRES}`,
    parameters: downtimeParam,
    responses: {
      200: {
        description: 'Not posted again',
        content: {
          'application/json': {
            schema: createItemResponseSchema(z.object({}), 'Confirmed downtime action'),
          },
        },
      },
      ...errors,
    },
  },
})
