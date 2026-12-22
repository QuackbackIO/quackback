import type { z } from 'zod'
import type { SkillId, AssistantGuidanceRuleId } from '@quackback/ids'
import { NotFoundError } from '@/lib/shared/errors'
import { recordAuditEvent } from '@/lib/server/audit/log'
import type { AssistantAvailability } from '@/lib/shared/assistant/availability'
import * as skills from '../assistant/skills.service'
import * as guidance from '../assistant/guidance.service'
import { apiKeyAuditActor, type ApiAuthContext } from './auth'
import {
  aiCredentialPermissions,
  availabilityForNewItem,
  assertCredentialCanChangeAiItem,
} from './ai-knowledge'
import { parseTypeId } from './validation'
import type {
  newSkill,
  patchSkill,
  newGuidance,
  patchGuidance,
  orderGuidance,
} from './ai-library-contract'

const held = (auth: ApiAuthContext) => aiCredentialPermissions(auth.permissions, auth.apiKey.scopes)
const guard =
  (auth: ApiAuthContext) =>
  (current: AssistantAvailability | null, next: AssistantAvailability | null) =>
    assertCredentialCanChangeAiItem(held(auth), current, next)
const skillId = (id: string) => parseTypeId<SkillId>(id, 'skill')
const ruleId = (id: string) => parseTypeId<AssistantGuidanceRuleId>(id, 'assistant_guidance')
function missing(): never {
  throw new NotFoundError('NOT_FOUND', 'Item not found.')
}

export async function aiTools() {
  const { resolveToolSpecs } = await import('../assistant/assistant.toolspec')
  return (await resolveToolSpecs())
    .filter((s) => s.risk !== 'control')
    .map(({ name, label, description, risk }) => ({
      name,
      label,
      description,
      risk: risk === 'write' ? 'write' : 'read',
    }))
}

export async function listSkills() {
  return (await skills.listSkills()).map(skills.toSkillDTO)
}
export async function skill(id: string) {
  const row = await skills.getSkill(skillId(id))
  return row ? skills.toSkillDTO(row) : missing()
}
async function auditSkill(
  auth: ApiAuthContext,
  headers: Headers,
  event: 'assistant.skill.updated' | 'assistant.skill.created',
  row: skills.SkillRow
) {
  await recordAuditEvent({
    event,
    actor: apiKeyAuditActor(auth),
    headers,
    target: { type: 'skill', id: row.id },
    after: { name: row.name, enabled: row.enabled, assignments: row.assignments },
  })
  return skills.toSkillDTO(row)
}
export async function addSkill(
  auth: ApiAuthContext,
  input: z.infer<typeof newSkill>,
  headers: Headers
) {
  guard(auth)(null, input.assignments)
  return auditSkill(
    auth,
    headers,
    'assistant.skill.created',
    await skills.createSkill({ ...input, createdByPrincipalId: auth.principalId })
  )
}
export async function editSkill(
  auth: ApiAuthContext,
  id: string,
  input: z.infer<typeof patchSkill>,
  headers: Headers
) {
  const row = await skills.updateSkill(skillId(id), input, guard(auth))
  return row ? auditSkill(auth, headers, 'assistant.skill.updated', row) : missing()
}
export async function removeSkill(auth: ApiAuthContext, id: string, headers: Headers) {
  if (!(await skills.deleteSkill(skillId(id), guard(auth)))) return missing()
  await recordAuditEvent({
    event: 'assistant.skill.deleted',
    actor: apiKeyAuditActor(auth),
    headers,
    target: { type: 'skill', id },
  })
  return { id }
}

function project(row: guidance.AssistantGuidanceRule) {
  const {
    id,
    name,
    instruction,
    appliesWhen,
    enabled,
    priority,
    availability,
    agent,
    createdAt,
    updatedAt,
  } = row
  return {
    id,
    name,
    instruction,
    appliesWhen,
    enabled,
    priority,
    availability,
    homeOnly: agent === 'workspace',
    createdAt,
    updatedAt,
  }
}
export async function listGuidance() {
  return {
    rules: (await guidance.listGuidanceRules()).map(project),
    charBudget: guidance.GUIDANCE_CHAR_BUDGET,
  }
}
export async function guidanceStats() {
  const { getGuidanceRuleStats } = await import('../assistant/guidance-stats')
  return Object.entries(await getGuidanceRuleStats()).map(([id, stats]) => ({ id, ...stats }))
}
async function auditRule(
  auth: ApiAuthContext,
  headers: Headers,
  event: 'assistant.guidance.created' | 'assistant.guidance.updated',
  row: guidance.AssistantGuidanceRule
) {
  const { id, name, appliesWhen, enabled, availability, priority } = row
  await recordAuditEvent({
    event,
    actor: apiKeyAuditActor(auth),
    headers,
    target: { type: 'assistant_guidance', id },
    after: { name, alwaysOn: appliesWhen === null, enabled, availability, priority },
  })
  return project(row)
}
export async function addGuidance(
  auth: ApiAuthContext,
  input: z.infer<typeof newGuidance>,
  headers: Headers
) {
  const availability = availabilityForNewItem(held(auth), input.availability)
  guard(auth)(null, availability)
  return auditRule(
    auth,
    headers,
    'assistant.guidance.created',
    await guidance.createGuidanceRule({ ...input, availability, createdById: auth.principalId })
  )
}
export async function editGuidance(
  auth: ApiAuthContext,
  id: string,
  input: z.infer<typeof patchGuidance>,
  headers: Headers
) {
  const row = await guidance.updateGuidanceRule(ruleId(id), input, (current) =>
    guard(auth)(current, input.availability ?? null)
  )
  return row ? auditRule(auth, headers, 'assistant.guidance.updated', row) : missing()
}
export async function reorderGuidance(
  auth: ApiAuthContext,
  input: z.infer<typeof orderGuidance>,
  headers: Headers
) {
  const ids = input.ruleIds.map(ruleId)
  await guidance.reorderGuidanceRules(ids, (current) => guard(auth)(current, null))
  await recordAuditEvent({
    event: 'assistant.guidance.reordered',
    actor: apiKeyAuditActor(auth),
    headers,
    metadata: { count: ids.length },
  })
  return { ids }
}
export async function removeGuidance(auth: ApiAuthContext, id: string, headers: Headers) {
  await guidance.deleteGuidanceRule(ruleId(id), (current) => guard(auth)(current, null))
  await recordAuditEvent({
    event: 'assistant.guidance.deleted',
    actor: apiKeyAuditActor(auth),
    headers,
    target: { type: 'assistant_guidance', id },
  })
  return { id }
}
