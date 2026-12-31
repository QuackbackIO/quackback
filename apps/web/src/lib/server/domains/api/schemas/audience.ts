import { resource } from './resource'
import { cursorListErrors } from './errors'
import {
  segmentCreate,
  segmentPatch,
  memberQuery,
  valueQuery,
  assignTag,
  mergeLead,
} from '../audience-contract'
import { z } from 'zod'
import { TypeIdSchema as id } from '../openapi'
const summary = z.object({ id, name: z.string(), color: z.string() })
const tagged = z.object({ principalId: id, tagId: id })
const blocked = z.object({ id, blocked: z.boolean() })
const json = z.record(z.string(), z.unknown()).nullable()
const segment = summary.extend({
  slug: z.string(),
  description: z.string().nullable(),
  type: z.enum(['manual', 'dynamic']),
  rules: json,
  evaluationSchedule: json,
  weightConfig: json,
  createdAt: z.string(),
  updatedAt: z.string(),
})
const info = segment.extend({ memberCount: z.number().int() })
const saved = segment.extend({ scheduleSynced: z.boolean() })
const evaluation = z.object({ segmentId: id, added: z.number(), removed: z.number() })

resource('/segments', 'Segments', {
  get: { summary: 'List audience segments with membership counts', data: z.array(info) },
  post: {
    summary: 'Create a manual or rule-based segment',
    body: segmentCreate,
    created: true,
    data: saved,
  },
})
resource('/segments/{slug}', 'Segments', {
  get: { summary: 'Get a segment by slug', data: info },
  patch: { summary: 'Change audience rules, schedule or weight', body: segmentPatch, data: saved },
  delete: {
    summary: 'Delete a segment that is not used for board access',
    data: z.object({ id, deleted: z.literal(true) }),
  },
})
resource('/segments/{slug}/members', 'Segments', {
  get: {
    summary: 'Page through audience membership and its source',
    description: 'Requires read:feedback and all corresponding workspace permissions.',
    query: memberQuery,
    errors: cursorListErrors,
    data: z.array(z.object({ id, source: z.string(), addedAt: z.string() })),
  },
})
resource('/segments/{slug}/evaluate', 'Segments', {
  post: { summary: 'Apply the saved rules to a dynamic segment', data: evaluation },
})
resource('/segments/actions/evaluate-all', 'Segments', {
  post: {
    summary: 'Re-evaluate every dynamic segment',
    data: z.array(
      evaluation.partial({ added: true, removed: true }).extend({ error: z.string().optional() })
    ),
  },
})
resource('/segments/attributes/values', 'Segments', {
  get: {
    summary: 'Find values for a segment rule',
    description: 'Requires read:feedback and all corresponding workspace permissions.',
    query: valueQuery,
    data: z.object({ values: z.array(z.object({ value: z.string(), count: z.number() })) }),
  },
})
resource('/users/{principalId}/segments', 'Users', {
  get: {
    summary: 'List segments that include a person',
    description: 'Requires read:feedback and all corresponding workspace permissions.',
    data: z.array(summary.extend({ type: segment.shape.type })),
  },
})
resource('/user-tags', 'Users', {
  get: { summary: 'List the available people tags', data: z.array(summary) },
})
resource('/users/{principalId}/tags', 'Users', {
  get: { summary: 'List tags on a person', data: z.array(summary) },
  post: {
    summary: 'Assign an existing user tag or create one by name',
    body: assignTag,
    data: tagged,
  },
})
resource('/users/{principalId}/tags/{userTagId}', 'Users', {
  delete: { summary: 'Remove a user tag from a person', data: tagged },
})
resource('/users/{principalId}/merge', 'Users', {
  post: {
    summary: 'Merge an anonymous lead into a portal user',
    body: mergeLead,
    data: z.object({ id, merged: id }),
  },
})
resource('/users/{principalId}/block', 'Users', {
  get: {
    summary: 'Check if a person is blocked',
    data: z.object({ blockedAt: z.string().nullable() }),
  },
  post: { summary: 'Block a customer from using the workspace', data: blocked },
  delete: {
    summary: 'Clear a person’s block, including after promotion to the team',
    data: blocked,
  },
})
