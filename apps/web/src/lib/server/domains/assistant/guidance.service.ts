/**
 * Situational-guidance persistence and deterministic role prefiltering.
 *
 * A rule applies to the Agent, Copilot or both (`available_to_*`, read
 * through `guidanceAvailableTo`). Which rules a turn gets, by agent kind:
 * - 'agent': rules available to the Agent;
 * - 'copilot': rules available to Copilot;
 * - 'workspace' (the Home chat): legacy rules whose owner is 'workspace',
 *   exactly as before. No write sets that owner, and Copilot rules do not
 *   reach the Home chat, so nothing changes for it.
 */
import { db, eq, and, inArray, asc, assistantGuidanceRules, sql } from '@/lib/server/db'
import type { SQL } from 'drizzle-orm'
import type { AssistantGuidanceRuleId, PrincipalId } from '@quackback/ids'
import { positionCaseSql } from '@/lib/server/utils'
import { ValidationError } from '@/lib/shared/errors'
import {
  ASSISTANT_GUIDANCE_CHAR_BUDGET,
  ASSISTANT_GUIDANCE_MAX_ENABLED_CANDIDATES,
  assistantGuidanceAgentSchema,
  assistantGuidanceRuleInputSchema,
  assistantGuidanceRulePatchSchema,
  type AssistantGuidanceAgent,
  type AssistantGuidanceRuleInput,
  type AssistantGuidanceRulePatch,
} from '@/lib/shared/assistant/guidance'
import {
  guidanceAgentFromAvailability,
  guidanceAvailability,
  guidanceManagedSides,
  type AssistantAvailability,
} from '@/lib/shared/assistant/availability'
import { guidanceAvailableTo } from './knowledge-availability'

type GuidanceRow = typeof assistantGuidanceRules.$inferSelect

/** A stored rule with the assistants it applies to resolved (flags, else legacy owner). */
export type AssistantGuidanceRule = GuidanceRow & { availability: AssistantAvailability }
export type GuidanceRuleInput = AssistantGuidanceRuleInput

/** Checks the caller may change a rule available to `current`; throws to refuse. */
export type GuidanceAuthorizer = (current: AssistantAvailability) => void

export const GUIDANCE_MAX_ENABLED_PER_ROLE_CHANNEL = ASSISTANT_GUIDANCE_MAX_ENABLED_CANDIDATES
export const GUIDANCE_CHAR_BUDGET = ASSISTANT_GUIDANCE_CHAR_BUDGET

function validationError(error: unknown): never {
  const issueMessage =
    typeof error === 'object' && error !== null && 'issues' in error
      ? (error as { issues?: Array<{ message?: string }> }).issues?.[0]?.message
      : undefined
  throw new ValidationError('VALIDATION_ERROR', issueMessage ?? 'Invalid guidance rule')
}

function withAvailability(row: GuidanceRow): AssistantGuidanceRule {
  return { ...row, availability: guidanceAvailability(row) }
}

/** The stored columns for an availability: the flags and the legacy owner beside them. */
function availabilityColumns(availability: AssistantAvailability) {
  return {
    availableToAgent: availability.agent,
    availableToCopilot: availability.copilot,
    agent: guidanceAgentFromAvailability(availability),
  }
}

/** Which rules a turn of this agent kind gets. See the module comment. */
function rulesForAgentKind(agent: AssistantGuidanceAgent): SQL {
  switch (agent) {
    case 'agent':
      return guidanceAvailableTo('agent')
    case 'copilot':
      return guidanceAvailableTo('copilot')
    case 'workspace':
      return sql`${assistantGuidanceRules.agent} = 'workspace'`
    default: {
      const exhaustive: never = agent
      throw new Error(`rulesForAgentKind: unhandled agent "${exhaustive}"`)
    }
  }
}

export async function createGuidanceRule(
  input: GuidanceRuleInput & { createdById?: PrincipalId }
): Promise<AssistantGuidanceRule> {
  const parsed = assistantGuidanceRuleInputSchema.safeParse(input)
  if (!parsed.success) validationError(parsed.error)
  const { availability, ...fields } = parsed.data
  // The server fn resolves the default from the creator's permissions; a
  // direct caller must say.
  if (!availability) validationError({ issues: [{ message: 'Choose at least one assistant' }] })
  const [row] = await db
    .insert(assistantGuidanceRules)
    .values({
      ...fields,
      ...availabilityColumns(availability),
      createdById: input.createdById ?? null,
    })
    .returning()
  return withAvailability(row)
}

export async function listGuidanceRules(
  opts: { enabledOnly?: boolean } = {}
): Promise<AssistantGuidanceRule[]> {
  const conditions = []
  if (opts.enabledOnly) conditions.push(eq(assistantGuidanceRules.enabled, true))
  const rows = await db
    .select()
    .from(assistantGuidanceRules)
    .where(conditions.length ? and(...conditions) : undefined)
    .orderBy(asc(assistantGuidanceRules.priority), asc(assistantGuidanceRules.createdAt))
  return rows.map(withAvailability)
}

/** Enabled candidates for one resolved agent kind, in application priority order. */
export async function listEnabledGuidanceCandidates(opts: {
  agent: AssistantGuidanceAgent
}): Promise<AssistantGuidanceRule[]> {
  const agent = assistantGuidanceAgentSchema.safeParse(opts.agent)
  if (!agent.success) validationError(agent.error)

  const rows = await db
    .select()
    .from(assistantGuidanceRules)
    .where(and(eq(assistantGuidanceRules.enabled, true), rulesForAgentKind(agent.data)))
    .orderBy(asc(assistantGuidanceRules.priority), asc(assistantGuidanceRules.createdAt))
    .limit(ASSISTANT_GUIDANCE_MAX_ENABLED_CANDIDATES)
  return rows.map(withAvailability)
}

/**
 * Update a rule. `authorize` sees the rule's current availability, read under
 * a row lock in the same transaction as the write, so a concurrent change
 * cannot slip between the check and the write.
 */
export async function updateGuidanceRule(
  id: AssistantGuidanceRuleId,
  patch: AssistantGuidanceRulePatch,
  authorize?: GuidanceAuthorizer
): Promise<AssistantGuidanceRule | null> {
  const parsed = assistantGuidanceRulePatchSchema.safeParse(patch)
  if (!parsed.success) validationError(parsed.error)
  const values: Partial<typeof assistantGuidanceRules.$inferInsert> = { updatedAt: new Date() }
  if (parsed.data.name !== undefined) values.name = parsed.data.name
  if (parsed.data.appliesWhen !== undefined) values.appliesWhen = parsed.data.appliesWhen
  if (parsed.data.instruction !== undefined) values.instruction = parsed.data.instruction
  if (parsed.data.availability !== undefined)
    Object.assign(values, availabilityColumns(parsed.data.availability))
  if (parsed.data.enabled !== undefined) values.enabled = parsed.data.enabled
  if (parsed.data.priority !== undefined) values.priority = parsed.data.priority
  return db.transaction(async (tx) => {
    const [current] = await tx
      .select()
      .from(assistantGuidanceRules)
      .where(eq(assistantGuidanceRules.id, id))
      .for('update')
    if (!current) return null
    authorize?.(guidanceManagedSides(current))
    // A Home chat rule is reached through its owner alone; giving it Agent or
    // Copilot availability would rewrite that owner and take it off the Home
    // chat without a word, so it keeps its own.
    if (current.agent === 'workspace' && parsed.data.availability !== undefined) {
      throw new ValidationError(
        'VALIDATION_ERROR',
        'This guidance belongs to the Home chat; its assistants cannot be changed.'
      )
    }
    const [row] = await tx
      .update(assistantGuidanceRules)
      .set(values)
      .where(eq(assistantGuidanceRules.id, id))
      .returning()
    return row ? withAvailability(row) : null
  })
}

/**
 * Rewrite `priority` to match the given order (single batch UPDATE).
 * `authorize` sees each listed rule's current availability, under row locks.
 */
export async function reorderGuidanceRules(
  ids: AssistantGuidanceRuleId[],
  authorize?: GuidanceAuthorizer
): Promise<void> {
  if (!ids || ids.length === 0) return
  await db.transaction(async (tx) => {
    const current = await tx
      .select()
      .from(assistantGuidanceRules)
      .where(inArray(assistantGuidanceRules.id, ids))
      .for('update')
    if (current.length !== ids.length)
      throw new ValidationError('VALIDATION_ERROR', 'Choose distinct existing guidance rules.')
    for (const row of current) authorize?.(guidanceManagedSides(row))
    await tx
      .update(assistantGuidanceRules)
      .set({ priority: positionCaseSql(assistantGuidanceRules.id, ids), updatedAt: new Date() })
      .where(inArray(assistantGuidanceRules.id, ids))
  })
}

/** Delete a rule. `authorize` sees its current availability, under a row lock. */
export async function deleteGuidanceRule(
  id: AssistantGuidanceRuleId,
  authorize?: GuidanceAuthorizer
): Promise<void> {
  await db.transaction(async (tx) => {
    const [current] = await tx
      .select()
      .from(assistantGuidanceRules)
      .where(eq(assistantGuidanceRules.id, id))
      .for('update')
    if (!current) return
    authorize?.(guidanceManagedSides(current))
    await tx.delete(assistantGuidanceRules).where(eq(assistantGuidanceRules.id, id))
  })
}
