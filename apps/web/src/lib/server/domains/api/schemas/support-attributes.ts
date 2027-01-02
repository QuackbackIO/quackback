import { resource } from './resource'
import {
  attributeList,
  createAttributeSchema,
  patchAttribute,
  countAttributes,
  previewAttributeDetectionSchema,
  draftAttributeDescriptionsSchema,
  setSupportValue,
  setTicketValueSchema,
} from '../support-attributes-contract'
import { z } from 'zod'
import { TypeIdSchema as id } from '../openapi'
const option = z.object({ id: z.string(), label: z.string(), description: z.string().nullish() })
const definition = z.object({
  id,
  key: z.string(),
  label: z.string(),
  description: z.string().nullable(),
  fieldType: z.string(),
  options: z.array(option).nullable(),
  requiredToClose: z.boolean(),
  sourceHint: z.string().nullable(),
  aiDetect: z.boolean(),
  detectOnClose: z.boolean(),
  archivedAt: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
})
const archiveResult = definition.extend({
  pausedWorkflowIds: z
    .array(id)
    .optional()
    .describe('Workflows the archive paused, or still paused after a restore.'),
})
const values = z.object({ id, customAttributes: z.record(z.string(), z.unknown()) })

resource('/conversation-attributes', 'Conversation attributes', {
  get: {
    summary: 'List support attribute definitions and stable option IDs',
    query: attributeList,
    data: z.array(definition),
  },
  post: {
    summary: 'Define an attribute on conversations and tickets',
    body: createAttributeSchema,
    created: true,
    data: definition,
  },
})
resource('/conversation-attributes/{supportAttributeId}', 'Conversation attributes', {
  patch: {
    summary: 'Change field settings, rename or append options',
    description:
      'Existing options keep their IDs. Include every current option when editing options. Field types and keys are immutable.',
    body: patchAttribute,
    data: definition,
  },
})
resource('/conversation-attributes/{supportAttributeId}/archive', 'Conversation attributes', {
  post: {
    summary: 'Archive a definition while reserving its key',
    description:
      'Saved values are kept. Live workflows that use the attribute are paused, and views that filter by it match nothing until it is restored.',
    data: archiveResult,
  },
})
resource('/conversation-attributes/{supportAttributeId}/restore', 'Conversation attributes', {
  post: {
    summary: 'Restore an archived definition',
    description: 'Workflows paused by the archive stay paused.',
    data: archiveResult,
  },
})
resource('/conversation-attributes/counts', 'Conversation attributes', {
  get: {
    summary: 'Count options on conversations you can see',
    query: countAttributes,
    data: z.array(
      z.object({ optionId: z.string().nullable(), label: z.string(), count: z.number().int() })
    ),
  },
})
resource('/conversation-attributes/preview', 'Conversation attributes', {
  post: {
    summary: 'Test AI detection on a sample message',
    description:
      'Sends the supplied sample to the configured AI provider. Requires AI access and may use credits. No record is updated.',
    body: previewAttributeDetectionSchema,
    data: z.object({
      optionId: z.string().nullable(),
      optionLabel: z.string().nullable(),
      reasoning: z.string(),
    }),
  },
})
resource('/conversation-attributes/draft', 'Conversation attributes', {
  post: {
    summary: 'Generate candidate option descriptions with AI',
    description:
      'Sends the supplied labels to the configured AI provider. Requires AI access and may use credits. Does not save the results.',
    body: draftAttributeDescriptionsSchema,
    data: z.object({
      attributeDescription: z.string(),
      options: z.array(z.object({ label: z.string(), description: z.string() })),
    }),
  },
})
resource('/conversations/{conversationId}/attributes', 'Conversation attributes', {
  get: { summary: 'Read attribute values for a visible conversation', data: values },
  patch: {
    summary: 'Set or clear a conversation attribute',
    description:
      'Requires write:chat and both permissions. Send null to clear a value. For select fields, use stable option IDs from conversation-attributes list. Send dates as YYYY-MM-DD and date_time values as YYYY-MM-DDTHH:mm with Z or an offset such as +02:00; they are saved in UTC.',
    body: setSupportValue,
    data: values,
  },
})
const fieldValues = z.record(z.string(), z.unknown()).meta({
  description:
    'Bare ticket answers, including keys also used by workspace attributes. Select answers use current option names.',
})

resource('/tickets/{ticketId}/attributes', 'Conversation attributes', {
  get: {
    summary: 'Read ticket attributes and field answers',
    data: values.extend({ fieldValues }),
  },
  patch: {
    summary: 'Set or clear a ticket attribute or field answer',
    description:
      'Requires write:chat, ticket.view and ticket.set_status. Omit kind for workspace attributes and use stable option IDs. Send kind "field" for ticket type answers and use the current or an earlier option name. Send null to clear an optional field. Field edits also return fieldValues. Send workspace dates as YYYY-MM-DD and date_time values as YYYY-MM-DDTHH:mm with Z or an offset such as +02:00; they are saved in UTC.',
    body: setTicketValueSchema,
    data: values.extend({ fieldValues: fieldValues.optional() }),
  },
})
