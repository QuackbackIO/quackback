/**
 * Guidance-rule CRUD and the tool catalogue projection for the assistant
 * customization settings UI. A rule applies to the Agent, Copilot or both;
 * changing one takes the AI permission of every assistant it is on now and
 * every assistant it is put on (`assertCanChangeAiItem`). Lists and the tool
 * catalogue open to either AI permission; the tool list is read-only metadata
 * about the same catalogue prompt assembly and the approval pipeline consume.
 */
import { z } from 'zod'
import { createServerFn } from '@tanstack/react-start'
import { getRequestHeaders } from '@tanstack/react-start/server'
import type { AssistantGuidanceRuleId } from '@quackback/ids'
import {
  assistantGuidanceRuleInputSchema,
  assistantGuidanceRulePatchSchema,
} from '@/lib/shared/assistant/guidance'
import { logger } from '@/lib/server/logger'
import { recordAuditEvent, actorFromAuth } from '@/lib/server/audit/log'
import { requireAuth, assertAnyPermission } from './auth-helpers'
import { AI_ANY_PERMISSIONS } from '@/lib/shared/ai-permissions'
import { assertCanChangeAiItem, requestedAvailability } from './ai-item-access'

const log = logger.child({ component: 'assistant-guidance' })

const createGuidanceRuleSchema = assistantGuidanceRuleInputSchema
const updateGuidanceRuleSchema = assistantGuidanceRulePatchSchema.extend({ id: z.string() })

const reorderGuidanceRulesSchema = z.object({
  ids: z.array(z.string()).min(1),
})

const deleteGuidanceRuleSchema = z.object({ id: z.string() })

/** All guidance rules, enabled or not — the admin list shows every rule. */
export const listGuidanceRulesFn = createServerFn({ method: 'GET' }).handler(async () => {
  log.debug('list guidance rules')
  assertAnyPermission(await requireAuth(), AI_ANY_PERMISSIONS)
  const { listGuidanceRules, GUIDANCE_CHAR_BUDGET } =
    await import('@/lib/server/domains/assistant/guidance.service')
  const rules = await listGuidanceRules({ enabledOnly: false })
  return { rules, charBudget: GUIDANCE_CHAR_BUDGET }
})

export const createGuidanceRuleFn = createServerFn({ method: 'POST' })
  .validator(createGuidanceRuleSchema)
  .handler(async ({ data }) => {
    log.info('create guidance rule')
    const ctx = await requireAuth()
    const availability = requestedAvailability(ctx, data.availability)
    assertCanChangeAiItem(ctx, null, availability)
    const { createGuidanceRule } = await import('@/lib/server/domains/assistant/guidance.service')
    const rule = await createGuidanceRule({
      name: data.name,
      appliesWhen: data.appliesWhen,
      instruction: data.instruction,
      availability,
      enabled: data.enabled,
      priority: data.priority,
      createdById: ctx.principal.id,
    })
    await recordAuditEvent({
      event: 'assistant.guidance.created',
      actor: actorFromAuth(ctx),
      headers: getRequestHeaders(),
      target: { type: 'assistant_guidance', id: rule.id },
      after: {
        name: rule.name,
        alwaysOn: rule.appliesWhen === null,
        enabled: rule.enabled,
        availability: rule.availability,
        priority: rule.priority,
      },
    })
    return rule
  })

export const updateGuidanceRuleFn = createServerFn({ method: 'POST' })
  .validator(updateGuidanceRuleSchema)
  .handler(async ({ data }) => {
    log.info('update guidance rule')
    const ctx = await requireAuth()
    assertCanChangeAiItem(ctx, null, data.availability ?? null)
    const { updateGuidanceRule } = await import('@/lib/server/domains/assistant/guidance.service')
    const rule = await updateGuidanceRule(
      data.id as AssistantGuidanceRuleId,
      {
        name: data.name,
        appliesWhen: data.appliesWhen,
        instruction: data.instruction,
        availability: data.availability,
        enabled: data.enabled,
        priority: data.priority,
      },
      (current) => assertCanChangeAiItem(ctx, current, data.availability ?? null)
    )
    await recordAuditEvent({
      event: 'assistant.guidance.updated',
      actor: actorFromAuth(ctx),
      headers: getRequestHeaders(),
      target: { type: 'assistant_guidance', id: data.id },
      after: rule
        ? {
            name: rule.name,
            alwaysOn: rule.appliesWhen === null,
            enabled: rule.enabled,
            availability: rule.availability,
            priority: rule.priority,
          }
        : null,
    })
    return rule
  })

/**
 * Reorder rules. Takes the permission of every assistant any listed rule is
 * on, since moving a rule changes where it sits for each assistant it serves.
 */
export const reorderGuidanceRulesFn = createServerFn({ method: 'POST' })
  .validator(reorderGuidanceRulesSchema)
  .handler(async ({ data }) => {
    log.info('reorder guidance rules')
    const ctx = await requireAuth()
    assertCanChangeAiItem(ctx, null, null)
    const { reorderGuidanceRules } = await import('@/lib/server/domains/assistant/guidance.service')
    await reorderGuidanceRules(data.ids as AssistantGuidanceRuleId[], (current) =>
      assertCanChangeAiItem(ctx, current, null)
    )
    await recordAuditEvent({
      event: 'assistant.guidance.reordered',
      actor: actorFromAuth(ctx),
      headers: getRequestHeaders(),
      metadata: { count: data.ids.length },
    })
    return { ids: data.ids }
  })

export const deleteGuidanceRuleFn = createServerFn({ method: 'POST' })
  .validator(deleteGuidanceRuleSchema)
  .handler(async ({ data }) => {
    log.info('delete guidance rule')
    const ctx = await requireAuth()
    assertCanChangeAiItem(ctx, null, null)
    const { deleteGuidanceRule } = await import('@/lib/server/domains/assistant/guidance.service')
    await deleteGuidanceRule(data.id as AssistantGuidanceRuleId, (current) =>
      assertCanChangeAiItem(ctx, current, null)
    )
    await recordAuditEvent({
      event: 'assistant.guidance.deleted',
      actor: actorFromAuth(ctx),
      headers: getRequestHeaders(),
      target: { type: 'assistant_guidance', id: data.id },
    })
    return { id: data.id }
  })

/** The projected shape of a tool spec — everything the settings UI needs, nothing model-facing. */
export interface AssistantToolSummary {
  name: string
  label: string
  description: string
  risk: 'read' | 'write'
}

/** The built-in tool catalogue projected for the settings UI. */
export const listAssistantToolsFn = createServerFn({ method: 'GET' }).handler(async () => {
  log.debug('list assistant tools')
  assertAnyPermission(await requireAuth(), AI_ANY_PERMISSIONS)
  const { resolveToolSpecs } = await import('@/lib/server/domains/assistant/assistant.toolspec')
  const specs = await resolveToolSpecs()
  // Core control tools (handoff/inability) are protocol primitives, not
  // workspace-listed capabilities. They stay in Quackback AI's catalogue but do not
  // appear in the admin surface.
  return specs
    .filter((spec) => spec.risk !== 'control')
    .map((spec): AssistantToolSummary => ({
      name: spec.name,
      label: spec.label,
      description: spec.description,
      // The filter above removes control tools; spell the narrowing here
      // because Array.filter does not refine an object property union.
      risk: spec.risk === 'write' ? 'write' : 'read',
    }))
})
