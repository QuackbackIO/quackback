import { resource } from './resource'
import {
  newSkill,
  patchSkill,
  newGuidance,
  orderGuidance,
  patchGuidance,
} from '../ai-library-contract'
import { z } from 'zod'
import { TypeIdSchema as id } from '../openapi'
const availability = z.object({ agent: z.boolean(), copilot: z.boolean() })
const base = z.object({
  id,
  name: z.string(),
  enabled: z.boolean(),
  createdAt: z.string(),
  updatedAt: z.string(),
})
const rule = base.extend({
  availability,
  homeOnly: z.boolean(),
  instruction: z.string(),
  appliesWhen: z.string().nullable(),
  priority: z.number(),
})
const skill = base.extend({
  assignments: availability.extend({ workspace: z.boolean().optional() }),
  instructions: z.string(),
  whenToUse: z.string(),
})

resource('/ai/tools', 'Quackback AI', {
  get: {
    summary: 'List available tools with read or write risk',
    description: 'The shared library is visible to managers of either assistant.',
    data: z.array(
      z.object({
        name: z.string(),
        label: z.string(),
        description: z.string(),
        risk: z.enum(['read', 'write']),
      })
    ),
  },
})
resource('/ai/skills', 'Quackback AI', {
  get: {
    summary: 'List skills with instructions and assignments',
    description: 'The shared library is visible to managers of either assistant.',
    data: z.array(skill),
  },
  post: {
    summary: 'Add an AI skill, unassigned unless you choose the assistants',
    description:
      'Requires permission to manage every assistant this item affects, before and after the change.',
    body: newSkill,
    created: true,
    data: skill,
  },
})
resource('/ai/skills/{skillId}', 'Quackback AI', {
  get: {
    summary: 'Read a skill and see which assistants use it',
    description: 'The shared library is visible to managers of either assistant.',
    data: skill,
  },
  patch: {
    summary: 'Edit instructions, enable a skill or change assignments',
    description:
      'Requires permission to manage every assistant this item affects, before and after the change.',
    body: patchSkill,
    data: skill,
  },
  delete: {
    summary: 'Remove a skill from all its assistants',
    description:
      'Requires permission to manage every assistant this item affects, before and after the change.',
    data: z.object({ id }),
  },
})
resource('/ai/guidance', 'Quackback AI', {
  get: {
    summary: 'List all guidance rules in priority order and show the character budget',
    description: 'The shared library is visible to managers of either assistant.',
    data: z.object({ rules: z.array(rule), charBudget: z.number() }),
  },
  post: {
    summary: 'Add guidance, by default for all assistants you manage',
    description:
      'Requires permission to manage every assistant this item affects, before and after the change.',
    body: newGuidance,
    created: true,
    data: rule,
  },
})
resource('/ai/guidance/stats', 'Quackback AI', {
  get: {
    summary: 'Count guidance applications by rule with the most recent timestamp',
    description: 'The shared library is visible to managers of either assistant.',
    data: z.array(z.object({ id, applied: z.number(), lastAppliedAt: z.string() })),
  },
})
resource('/ai/guidance/order', 'Quackback AI', {
  put: {
    summary: 'Set guidance priority from the supplied rule order',
    description:
      'Requires permission to manage every assistant this item affects, before and after the change.',
    body: orderGuidance,
    data: z.object({ ids: z.array(id) }),
  },
})
resource('/ai/guidance/{guidanceId}', 'Quackback AI', {
  patch: {
    summary: 'Change guidance or the assistants that receive it',
    description:
      'Requires permission to manage every assistant this item affects, before and after the change.',
    body: patchGuidance,
    data: rule,
  },
  delete: {
    summary: 'Remove a rule from each assistant that uses it',
    description:
      'Requires permission to manage every assistant this item affects, before and after the change.',
    data: z.object({ id }),
  },
})
