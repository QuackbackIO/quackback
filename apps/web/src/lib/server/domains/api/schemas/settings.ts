/**
 * Settings API Schema Registrations
 */
import 'zod-openapi'
import { z } from 'zod'
import { registerPath, createItemResponseSchema, asSchema } from '../openapi'
import { errorResponses } from './errors'
import {
  SETTINGS_AREAS,
  lockedFieldSchema,
  settingsAnyAreaPatchSchema,
  settingsChangeEntrySchema,
  settingsReadSchemas,
} from '@/lib/shared/settings-registry'
import { EMAIL_PURPOSES, type EmailPurposeId } from '@quackback/email/purposes'
import { EMAIL_FOOTER_MAX_LENGTH } from '@/lib/shared/email-footer'

const AreaIdSchema = z.enum(SETTINGS_AREAS).meta({ example: 'messenger' })
const RevisionSchema = z.string().meta({
  description: 'A hash of the area value. Send it as If-Match to change the area.',
  example: '9f2c4a1d0b7e83a65c1f0d2e4b8a7c63',
})

const GatesSchema = z
  .object({
    permission: z.string().meta({ example: 'settings.manage' }),
  })
  .meta({ description: 'What a change to the area needs' })

const AreaSummarySchema = z
  .object({
    id: AreaIdSchema,
    title: z.string(),
    description: z.string(),
    revision: RevisionSchema,
    locked: z.array(lockedFieldSchema),
    gates: GatesSchema,
  })
  .meta({ description: 'A settings area' })

const AreaReadSchema = AreaSummarySchema.extend({
  value: z.record(z.string(), z.unknown()).meta({
    description:
      'The area value. Its shape depends on the area; see the request body of PATCH for the fields that can change.',
  }),
  secrets: z.record(z.string(), z.boolean()).meta({
    description: 'Whether each secret field is set. A secret itself is never returned.',
  }),
}).meta({ description: 'A settings area with its value' })

const ReceiptSchema = z
  .object({
    id: z.string().meta({ example: 'audit_01h455vb4pex5vsknk084sn02q' }),
    area: z.string(),
    appliedAt: z.string().meta({ format: 'date-time' }),
    revision: RevisionSchema,
    changes: z.array(settingsChangeEntrySchema),
    before: z.record(z.string(), z.unknown()),
    after: z.record(z.string(), z.unknown()),
    undoable: z.boolean(),
  })
  .meta({ description: 'What a write changed, with the values before and after' })

const ChangeResultSchema = z
  .object({
    status: z.enum(['applied', 'dry_run', 'noop']),
    receipt: ReceiptSchema.optional().meta({ description: 'Present when `status` is `applied`.' }),
    area: AreaIdSchema.optional(),
    revision: RevisionSchema.optional(),
    changes: z.array(settingsChangeEntrySchema).optional(),
  })
  .meta({
    description:
      'The outcome of a change. `applied` carries a receipt; `dry_run` carries the preview; `noop` means the patch already matched.',
  })

const UndoResultSchema = z
  .object({
    id: z.string(),
    area: AreaIdSchema,
    undone: z.literal(true),
    undoneAt: z.string().meta({ format: 'date-time' }),
  })
  .meta({ description: 'The result of an undo' })

const PatchBodySchema = settingsAnyAreaPatchSchema.meta({
  description: `A merge patch. Send only the fields to change; arrays replace. The fields depend on the area. Areas: ${SETTINGS_AREAS.join(', ')}. Read values: ${Object.keys(settingsReadSchemas).join(', ')}.`,
})

const areaParam = {
  name: 'area',
  in: 'path' as const,
  required: true,
  schema: { type: 'string' as const, enum: [...SETTINGS_AREAS] },
  description: 'Settings area',
}

registerPath('/settings', {
  get: {
    tags: ['Settings'],
    summary: 'List settings areas',
    description:
      'Returns the settings areas the key may read, each with its risk, revision and gates. Requires the read:settings scope.',
    responses: {
      200: {
        description: 'Settings areas',
        content: {
          'application/json': {
            schema: z.object({ data: z.array(AreaSummarySchema) }).meta({
              description: 'Settings areas',
            }),
          },
        },
      },
      ...errorResponses(403),
    },
  },
})

registerPath('/settings/{area}', {
  get: {
    tags: ['Settings'],
    summary: 'Get a settings area',
    description:
      'Returns the value, revision and locked fields of one area. The revision is also the ETag. Secrets only say whether they are set. Requires the read:settings scope.',
    parameters: [areaParam],
    responses: {
      200: {
        description: 'The area',
        headers: { ETag: { description: 'The revision, quoted', schema: { type: 'string' } } },
        content: {
          'application/json': { schema: createItemResponseSchema(AreaReadSchema, 'Settings area') },
        },
      },
      ...errorResponses(403, 404),
    },
  },
  patch: {
    tags: ['Settings'],
    summary: 'Change a settings area',
    description:
      'Applies a merge patch. If-Match must carry the revision you read: 428 when missing, 412 when stale, 423 when the patch changes a locked field. The change applies at once and returns 200 with a receipt you can undo. Add ?dry_run=true to preview without writing; If-Match is then optional. Requires the write:settings scope.',
    parameters: [
      areaParam,
      {
        name: 'If-Match',
        in: 'header',
        required: false,
        schema: { type: 'string' },
        description: 'The revision from the last read. Required unless dry_run=true.',
      },
      {
        name: 'dry_run',
        in: 'query',
        required: false,
        schema: { type: 'boolean' },
        description: 'Preview the change without writing it',
      },
    ],
    requestBody: {
      required: true,
      content: { 'application/json': { schema: asSchema(PatchBodySchema) } },
    },
    responses: {
      200: {
        description: 'Applied, previewed, or already matching',
        headers: { ETag: { description: 'The new revision, quoted', schema: { type: 'string' } } },
        content: {
          'application/json': { schema: createItemResponseSchema(ChangeResultSchema, 'Outcome') },
        },
      },
      ...errorResponses(400, 403, 404, 412, 423, 428),
    },
  },
})

registerPath('/settings/receipts/{receiptId}/undo', {
  post: {
    tags: ['Settings'],
    summary: 'Undo a settings change',
    description:
      'Restores what a receipt recorded while the values have not moved since (409 otherwise). A receipt is the id returned by an applied change. Requires the write:settings scope.',
    parameters: [
      {
        name: 'receiptId',
        in: 'path',
        required: true,
        schema: { type: 'string' },
        description: 'Receipt id',
      },
    ],
    responses: {
      200: {
        description: 'Undone',
        content: {
          'application/json': { schema: createItemResponseSchema(UndoResultSchema, 'Undone') },
        },
      },
      ...errorResponses(403, 404, 409),
    },
  },
})

// ============================================================================
// Email switches
// ============================================================================

const EmailSwitchSchema = z
  .object({
    id: z.enum(EMAIL_PURPOSES.map((p) => p.id) as [EmailPurposeId, ...EmailPurposeId[]]).meta({
      description: 'The email: one thing sent, to one audience, for one reason.',
      example: 'feedback.new_comment',
    }),
    module: z.enum([
      'feedback',
      'support',
      'tickets',
      'changelog',
      'status',
      'security',
      'notices',
    ]),
    audience: z.enum(['customers', 'team', 'both', 'subscribers', 'account']).meta({
      description: 'Who receives it',
    }),
    mode: z.enum(['switch', 'always', 'workflow', 'personal', 'on_request']).meta({
      description:
        'How a workspace controls it. Only `switch` emails can be turned off. `always` (sign-in, security, replies a person wrote), `workflow` (a workflow step decides), `personal` (a notice to one teammate about their own setup) and `on_request` (sent when someone asks for it) are always on.',
    }),
    on: z.boolean().meta({ description: 'Whether the workspace sends it' }),
    canChange: z.boolean().meta({ description: 'Whether this key may turn it on or off' }),
  })
  .meta({ description: 'A workspace email and whether it is on' })

const purposeIdParam = {
  name: 'purposeId',
  in: 'path' as const,
  required: true,
  schema: { type: 'string' as const, example: 'feedback.new_comment' },
  description: 'The email, as listed by GET /settings/email/switches',
}

registerPath('/settings/email/switches', {
  get: {
    tags: ['Settings'],
    summary: 'List workspace email switches',
    description:
      "Returns every email the workspace sends, with whether it is on and whether the key may change it. The support.workflow_message switch controls workflow messages and questions. It defaults to on. A switchable email is changed by its module's permission (board.manage for feedback, settings.moderation for moderation decisions, channel_account.manage for support and tickets, changelog.manage, status_page.manage) or by settings.manage. Requires the read:settings scope and one of those permissions.",
    responses: {
      200: {
        description: 'Workspace emails',
        content: {
          'application/json': {
            schema: z.object({ data: z.array(EmailSwitchSchema) }).meta({
              description: 'Workspace emails',
            }),
          },
        },
      },
      ...errorResponses(403),
    },
  },
})

registerPath('/settings/email/switches/{purposeId}', {
  patch: {
    tags: ['Settings'],
    summary: 'Turn a workspace email on or off',
    description:
      "Turns one email on or off for everyone in the workspace. Off means no email for it to anyone; in-app notifications carry on, and a send already queued is skipped. Needs the email's module permission or settings.manage (403 otherwise; a scoped key also needs the scope that permission maps to), and the write:settings scope. An email that is always on is refused with 423. Each change is recorded in the audit log.",
    parameters: [purposeIdParam],
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: asSchema(
            z
              .object({ on: z.boolean().meta({ description: 'true to send it, false to stop' }) })
              .meta({ description: 'The switch state' })
          ),
        },
      },
    },
    responses: {
      200: {
        description: 'The email with its new state',
        content: {
          'application/json': { schema: createItemResponseSchema(EmailSwitchSchema, 'Email') },
        },
      },
      ...errorResponses(400, 403, 404, 423),
    },
  },
})

// ============================================================================
// Email footer
// ============================================================================

const EmailFooterSchema = z
  .object({
    footer: z
      .string()
      .max(EMAIL_FOOTER_MAX_LENGTH)
      .meta({
        description: `The text shown at the bottom of every email, above the unsubscribe and preference lines. An empty string means no footer. At most ${EMAIL_FOOTER_MAX_LENGTH} characters.`,
        example: 'Acme Ltd, 20 Station Road, Leeds',
      }),
  })
  .meta({ description: 'The workspace email footer' })

registerPath('/settings/email/footer', {
  get: {
    tags: ['Settings'],
    summary: 'Get the workspace email footer',
    description:
      'Returns the text shown at the bottom of every email the workspace sends, or an empty string when there is none. Requires the read:settings scope and the settings.manage permission.',
    responses: {
      200: {
        description: 'The footer',
        content: {
          'application/json': { schema: createItemResponseSchema(EmailFooterSchema, 'Footer') },
        },
      },
      ...errorResponses(403),
    },
  },
  patch: {
    tags: ['Settings'],
    summary: 'Set the workspace email footer',
    description: `Sets the text shown at the bottom of every email, above the unsubscribe and preference lines, which always stay. Plain text only: up to ${EMAIL_FOOTER_MAX_LENGTH} characters, line breaks allowed, surrounding blank space trimmed. Markup and links are shown as typed, never as markup or links. An empty string removes the footer. Requires the write:settings scope and the settings.manage permission. Each change is recorded in the audit log.`,
    requestBody: {
      required: true,
      content: { 'application/json': { schema: asSchema(EmailFooterSchema) } },
    },
    responses: {
      200: {
        description: 'The footer as saved',
        content: {
          'application/json': { schema: createItemResponseSchema(EmailFooterSchema, 'Footer') },
        },
      },
      ...errorResponses(400, 403),
    },
  },
})
