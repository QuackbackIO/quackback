import { resource } from './resource'
import { conflictErrors, validationErrors } from './errors'
import {
  chooseBoard,
  chooseMembers,
  chooseComponents,
  chooseDomains,
} from '../limit-options-contract'
import { z } from 'zod'
import { TypeIdSchema as id } from '../openapi'
const cap = z.object({ key: z.string(), used: z.number(), cap: z.number() })
const info = cap.extend({ message: z.string() })
const choice = z.object({
  key: z.enum(['board', 'seats', 'statusComponents', 'sendingDomains']),
  cap: z.number(),
  selectedIds: z.array(id),
  lockedIds: z.array(id),
  revision: z.string(),
  candidates: z.array(z.object({ id, label: z.string(), disabled: z.boolean().optional() })),
})
const summary = z.object({
  enabled: z.boolean(),
  phase: z.enum(['ok', 'grace', 'enforced']),
  plan: z.string().nullable(),
  fromPlan: z.string().nullable(),
  graceEndsAt: z.string().nullable(),
  deadlineDay: z.string().nullable(),
  issues: z.array(info),
  fixed: z.array(cap),
  info: z.array(info.extend({ skipped: z.number().optional() })),
  features: z.array(z.object({ key: z.string(), count: z.number() })),
  choices: z.array(choice),
})
const applied = z.object({ ok: z.literal(true) })
const choices = {
  ...validationErrors('LIMIT_UNKNOWN', 'LIMIT_TOO_MANY'),
  ...conflictErrors('STALE_LIMITS', 'LIMIT_INACTIVE'),
}
const boardChoices = {
  ...choices,
  ...validationErrors('LIMIT_UNKNOWN', 'LIMIT_TOO_MANY', 'LIMIT_READ_ONLY'),
}
const choiceReview =
  'Supply the revision for this choice from the latest limits response. This selection leaves your subscription unchanged.'
const seatReview =
  'Supply the revision for seats from the latest limits response. Reserved seats count towards the cap. Unfilled seats are assigned in the default order. This selection leaves your subscription unchanged.'

resource('/members/seats', 'Members', {
  get: {
    summary: 'Count team seats, including pending invitations',
    data: z.object({
      members: z.number(),
      pendingInvites: z.number(),
      used: z.number(),
      limit: z.number().nullable(),
      available: z.number().nullable(),
    }),
  },
})
resource('/billing/limits', 'Billing', {
  get: {
    summary: 'Inspect grace periods, limits and available billing choices',
    description:
      'Member directory access is required to list choice candidates. These are workspace limits. No change to the subscription.',
    data: summary,
  },
})
resource('/billing/limits/board', 'Billing', {
  put: {
    summary: 'Select a board to keep open for feedback',
    description: choiceReview,
    body: chooseBoard,
    errors: boardChoices,
    data: applied,
  },
})
resource('/billing/limits/seats', 'Billing', {
  put: {
    summary: 'Choose teammates to keep active seats',
    description: seatReview,
    body: chooseMembers,
    errors: choices,
    data: applied,
  },
})
resource('/billing/limits/components', 'Billing', {
  put: {
    summary: 'Choose which status components stay public',
    description: choiceReview,
    body: chooseComponents,
    errors: choices,
    data: applied,
  },
})
resource('/billing/limits/domains', 'Billing', {
  put: {
    summary: 'Choose which sending domains stay active',
    description: choiceReview,
    body: chooseDomains,
    errors: choices,
    data: applied,
  },
})
resource('/workspace/limits', 'Workspace', {
  get: {
    summary: 'Inspect grace periods and choices for the areas you manage',
    description:
      'Candidates are visible to managers with the corresponding domain scope and permission.',
    data: summary,
  },
})
resource('/workspace/limits/board', 'Workspace', {
  put: {
    summary: 'Select a board to keep open for feedback',
    description: choiceReview,
    body: chooseBoard,
    errors: boardChoices,
    data: applied,
  },
})
resource('/workspace/limits/seats', 'Workspace', {
  put: {
    summary: 'Choose teammates to keep active seats',
    description: seatReview,
    body: chooseMembers,
    errors: choices,
    data: applied,
  },
})
resource('/workspace/limits/components', 'Workspace', {
  put: {
    summary: 'Choose which status components stay public',
    description: choiceReview,
    body: chooseComponents,
    errors: choices,
    data: applied,
  },
})
resource('/workspace/limits/domains', 'Workspace', {
  put: {
    summary: 'Choose which sending domains stay active',
    description: choiceReview,
    body: chooseDomains,
    errors: choices,
    data: applied,
  },
})
