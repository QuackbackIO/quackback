import { errorMessageForLog } from '@quackback/logger/errors'
import { RETRIEVED_CONTENT_NOTE } from './injection-guard'
import { isHomeTurn, isWorkspaceToolAllowed, workspaceProposalMode } from './workspace-safety'
import { toolPermissions } from './tool-permissions'
/**
 * Quackback AI's tool-execution pipeline: assembles the tool catalogue
 * (assistant.toolspec.ts) into TanStack AI server tools bound to a runtime
 * context, with each write tool's execution branch resolved from the turn's
 * role policy.
 *
 * Assembly runs once per turn — assistant.runtime.ts calls it before the
 * retry loop, since the role-derived write policy is turn-scoped config, not
 * per-attempt state; re-reading it on a retry could flip gating mid-turn.
 *
 * Per registered tool the wrapped execute runs: mode resolution (at assembly)
 * -> propose short-circuits to a pending action -> permission check ->
 * idempotency claim -> execute -> audit finalize. A tool error never escapes
 * into the model loop; it settles the audit row and returns a graceful note
 * instead.
 */
import { createHash } from 'node:crypto'
import { toolDefinition } from '@tanstack/ai'
import { can } from '@/lib/server/policy/authorize'
import { safeAiError } from '@/lib/server/domains/ai/safe-error'
import { logger } from '@/lib/server/logger'
import { assistantAttribution, runWithAuditAttribution } from '@/lib/server/audit/attribution'
import type { ConversationId, TicketId } from '@quackback/ids'
import type { AssistantToolContext, AssistantToolSpec } from './assistant.toolspec'
import { resolveToolSpecs, isNoParentResult, NO_CONVERSATION_NOTE } from './assistant.toolspec'
import {
  claimToolCall,
  finalizeToolCall,
  recordDeniedToolCall,
  type AssistantToolCall,
} from './tool-audit'
import { proposePendingAction, type AssistantPendingAction } from './pending-actions.service'
import type { PendingActionRequester } from './pending-action-decisions'
import { describeEnabledKnowledgeSources } from './retrieval-sources'

const log = logger.child({ component: 'assistant-tools' })

/**
 * Fold the turn's enabled-source enumeration into `search`'s
 * promptGuidance so the model learns which sources it may search this turn and
 * that it can target a subset. This makes the model-facing description dynamic
 * without touching the static tool definition — the spec/definition contract
 * stays fixed (the `sources` enum and output shape are the same every turn);
 * only the prompt line the "Your tools" section composes varies. Returns fresh
 * spec objects, never mutating the shared registry entries; `tools[i]` is
 * unaffected (it binds `spec.definition`, which is identical here).
 */
function withDynamicPromptGuidance(
  specs: AssistantToolSpec[],
  ctx: AssistantToolContext
): AssistantToolSpec[] {
  const home = isHomeTurn(ctx)
  const enumeration = describeEnabledKnowledgeSources(ctx.knowledge.sources, home)
  return specs.map((spec) => {
    if (home && spec.risk === 'write')
      return {
        ...spec,
        promptGuidance: `${spec.description} Calling this tool files a proposal. Nothing changes until the teammate clicks Apply.`,
      }
    if (home && spec.connector)
      return {
        ...spec,
        promptGuidance: `${spec.promptGuidance} Each call waits for the teammate to Allow or Skip it.`,
      }
    const knowledgeSearch = spec.name === knowledgeSearchToolName(ctx)
    return knowledgeSearch && enumeration
      ? { ...spec, promptGuidance: `${spec.promptGuidance} ${enumeration}` }
      : spec
  })
}

const HOME_KNOWLEDGE_SEARCH = 'search_knowledge'
const HOME_KNOWLEDGE_DESCRIPTION =
  'Search the enabled workspace knowledge sources the current viewer can see.'
const HOME_KNOWLEDGE_GUIDANCE =
  'Call before answering anything factual or product-related; refine the query once more if the first search misses, then answer with what you have. Cite only the source types and ids it returns.'

/** The knowledge retrieval tool's name for this turn's role and surface. */
export function knowledgeSearchToolName(ctx: Pick<AssistantToolContext, 'role' | 'agentKind'>) {
  return isHomeTurn(ctx) ? HOME_KNOWLEDGE_SEARCH : 'search'
}

const PENDING_APPROVAL_NOTE =
  'A teammate must approve this action; tell the customer it has been requested.'
// A customer conversation is handed to the team once the turn ends with a
// filed proposal (see assistant.orchestrator.ts), so Quackback AI says who picks it up.
const PENDING_HANDOFF_NOTE =
  'A teammate must confirm this action, and this conversation is being passed to the team. Tell the customer it has been requested and a teammate will pick it up.'
// With the Agent's handoff turned off the conversation still goes to the team
// for the approval, but Quackback AI promises only that the request gets confirmed.
const PENDING_CONFIRMATION_NOTE =
  'The team must confirm this action. Tell the customer the team will confirm this request; do not offer or promise anything else from a person.'
const CONNECTOR_ALLOW_NOTE =
  'The teammate sees an Allow or Skip card for this call. Say what you want to look up and stop; nothing was fetched yet.'
const DENIED_NOTE = 'This action is not permitted for the assistant.'
const DUPLICATE_NOTE = 'This action was already performed for this message.'
const FAILED_NOTE = 'This action could not be completed.'

/**
 * A tool's resolved execution branch for this turn (see
 * `resolveEffectiveToolMode`), decoupled from any saved per-tool config.
 */
export type ToolExecutionMode = 'autonomous' | 'propose' | 'simulate'

/**
 * Resolve a spec's execution branch for this turn from its risk class and the
 * turn's write policy (`ctx.writeToolPolicy`, selected from the role policy).
 * Built-in write tools also honor the per-agent dial this harvest adds
 * (`allow` / `ask` / `deny` on `config.agents.*.toolRules`). An absent key
 * leaves the turn's role policy deciding, which is the pre-dial behavior.
 *
 * - Control tools are agent-protocol primitives: always autonomous, on every
 *   deployment (the model must express handoff/inability as tool calls).
 * - Read tools only observe: always autonomous, never simulated or proposed.
 * - Write tools branch on `ctx.writeToolPolicy`:
 *   - 'propose' (the copilot Q&A surface): resolves to a pending-action
 *     proposal; the approval card IS the confirmation UX, so nothing fires
 *     without a human decision, regardless of `ctx.simulate`.
 *   - `ctx.simulate` true with policy unset/'simulate' (the admin sandbox):
 *     previews instead of running — there is no conversation to attach a
 *     claim, approval, or denial to.
 *   - otherwise ('execute', a real customer-support turn): autonomous, after
 *     the permission check `runWithPipeline` runs.
 */
export function resolveEffectiveToolMode(
  spec: AssistantToolSpec,
  ctx: AssistantToolContext
): ToolExecutionMode {
  if (workspaceProposalMode({ ...ctx, name: spec.name, risk: spec.risk })) return 'propose'
  if (spec.risk === 'control') return 'autonomous'
  if (spec.approvalPolicy === 'always') return 'autonomous'
  if (spec.approvalPolicy === 'approval') return 'propose'
  if (spec.risk !== 'write') return 'autonomous'
  // Workspace writes without an explicit dial still propose (connectors,
  // destructive MCP). Feedback create/assign stamp approvalPolicy: 'always'
  // so they execute as the asking teammate, like Linear Agent.
  if (ctx.role === 'workspace_assistant') return 'propose'
  if (ctx.writeToolPolicy === 'propose') return 'propose'
  if (ctx.simulate && (ctx.writeToolPolicy ?? 'simulate') === 'simulate') return 'simulate'
  return 'autonomous'
}

/**
 * The turn's actual parent kind (unified inbox §2.9/§3.3), for filtering the
 * catalogue against each spec's `parents`. `conversationId` wins when both
 * happen to be set (never true today — a turn grounds on exactly one item),
 * mirroring `runWithPipeline`'s own approval-parent choice below; the null-null
 * sandbox falls back to 'conversation', matching every pre-ticket spec's
 * existing (conversation-only) behavior there unchanged.
 */
function turnParentKind(ctx: AssistantToolContext): 'conversation' | 'ticket' {
  if (ctx.conversationId != null) return 'conversation'
  if (ctx.ticketId != null) return 'ticket'
  return 'conversation'
}

function previewArgs(args: unknown): Record<string, string> | undefined {
  if (!args || typeof args !== 'object') return undefined
  const out: Record<string, string> = {}
  for (const [key, value] of Object.entries(args as Record<string, unknown>)) {
    if (value == null) continue
    out[key] = typeof value === 'string' ? value : JSON.stringify(value)
  }
  return Object.keys(out).length > 0 ? out : undefined
}

/** JSON.stringify with object keys sorted, so equivalent args always hash the same. */
function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  if (value !== null && typeof value === 'object') {
    const keys = Object.keys(value as Record<string, unknown>).sort()
    return `{${keys
      .map((k) => `${JSON.stringify(k)}:${canonicalJson((value as Record<string, unknown>)[k])}`)
      .join(',')}}`
  }
  return JSON.stringify(value)
}

function hashArgs(args: unknown): string {
  return createHash('sha256').update(canonicalJson(args)).digest('hex')
}

/**
 * The write-tool idempotency key: stable across retries of the same customer
 * turn, distinct per tool and args. An explicit `spec.idempotencyKey` wins;
 * read-risk tools never need one (they never claim). `ctx.conversationId ??
 * ctx.ticketId` keys on whichever item this turn is grounded on (unified
 * inbox §2.9) — without this fallback a ticket-scoped turn's key would
 * collapse to a bare `null` item segment, colliding across every ticket
 * proposing the same tool with the same args instead of scoping per ticket
 * the way a conversation-scoped key already scopes per conversation.
 */
function resolveIdempotencyKey(
  spec: AssistantToolSpec,
  args: unknown,
  ctx: AssistantToolContext
): string | undefined {
  if (spec.idempotencyKey) return spec.idempotencyKey(args, ctx)
  if (spec.risk !== 'write') return undefined
  return `${ctx.conversationId ?? ctx.ticketId ?? ctx.workspaceThreadKey}:${ctx.latestCustomerMessageId}:${spec.name}:${hashArgs(args)}`
}

/**
 * Who files a proposal from an assistant turn: the assistant itself, for the
 * teammate it works for when there is one. The assistant can never decide its
 * own request; the teammate, like any qualified person, can.
 */
function assistantRequester(ctx: AssistantToolContext): PendingActionRequester {
  const person = ctx.actor.principalType === 'user' ? ctx.actor.principalId : null
  return {
    // A turn whose assistant identity is the person themselves has no agent
    // principal of its own to record.
    requestedById:
      ctx.assistantPrincipalId && ctx.assistantPrincipalId !== person
        ? ctx.assistantPrincipalId
        : null,
    onBehalfOfPrincipalId: person,
  }
}

/**
 * Run one tool call through the execution pipeline. `mode` arrives already
 * fully resolved (see `resolveEffectiveToolMode`); this function does no
 * further gating of its own, it only carries out what the mode says.
 * Simulate previews instead of running. Propose short-circuits to a pending
 * action (no permission check: the approving human authorizes it).
 * Autonomous checks every declared permission, then (write-risk only) claims
 * an idempotency slot, executes, and finalizes the audit row. Never throws:
 * an execution failure settles the audit row and returns a graceful note so
 * a tool error can't crash the turn.
 */
async function runWithPipeline(
  spec: AssistantToolSpec,
  mode: ToolExecutionMode,
  args: unknown,
  ctx: AssistantToolContext
): Promise<unknown> {
  ctx.ledger.toolCalls.push(spec.name)
  if (mode === 'simulate') {
    // A write tool's outcome resolved to a preview instead of a real run.
    // Two distinct reasons land here (see `AssistantToolContext.writeToolPolicy`
    // and `resolveEffectiveToolMode` for how the choice is made): the sandbox
    // has no real conversation to attach a claim, approval, or denial to
    // (nowhere to attach), while copilot has a real conversation but previews
    // anyway because a teammate asking Quackback AI a question about the
    // conversation must never let Quackback AI act in it (policy says preview).
    ctx.ledger.toolOutcomes.push({ name: spec.name, outcome: 'simulated' })
    return { simulated: true, summary: spec.summarize(args, ctx) }
  }

  if (mode === 'propose') {
    const summary = spec.summarize(args, ctx)
    // Polymorphic parent (unified inbox §3.3): whichever item this turn is
    // grounded on. `ctx.conversationId` wins when both happen to be set (never
    // true today — a turn grounds on exactly one item), matching every
    // pre-ticket caller's behavior unchanged.
    const parent = ctx.workspaceThreadKey
      ? { workspaceThreadKey: ctx.workspaceThreadKey }
      : ctx.conversationId
        ? { conversationId: ctx.conversationId }
        : { ticketId: ctx.ticketId as TicketId }
    const pending = await proposePendingAction({
      ...parent,
      involvementId: ctx.involvementId ?? undefined,
      toolName: spec.name,
      args: args as Record<string, unknown>,
      summary,
      originRole: ctx.role,
      requester: assistantRequester(ctx),
      // Same-shaped key as the autonomous branch's claim below: a synthesis
      // retry that re-runs this exact write-tool call for the same turn
      // dedupes onto the first proposal row instead of inserting a duplicate
      // and re-announcing the note (see proposePendingAction). Always
      // defined here — approval mode is only ever reached for a write-risk
      // spec (reads never support it), and resolveIdempotencyKey always
      // returns a key for a write-risk spec.
      idempotencyKey: resolveIdempotencyKey(spec, args, ctx),
    })
    // Mirrors how search records onto ctx.ledger.sources: the caller (the
    // copilot route, today) reads this ledger off the tool context after the
    // turn to surface what got proposed, alongside the customer-facing note
    // proposePendingAction already dropped in the thread. `pending` is the
    // EXISTING row on a deduped retry, so this still references the one real
    // proposal rather than a phantom second one.
    ctx.ledger.proposedActions.push({
      id: pending.id,
      toolName: spec.name,
      summary,
      label: spec.label,
      // What a decision on it must name, for a surface that posts its own card.
      ...(pending.argsDigest ? { contentHash: pending.argsDigest } : {}),
      ...(spec.connector
        ? {
            connector: spec.connector,
            ...(previewArgs(args) ? { argsPreview: previewArgs(args) } : {}),
          }
        : {}),
    })
    ctx.ledger.toolOutcomes.push({ name: spec.name, outcome: 'proposed' })
    return {
      status: 'pending_approval',
      note:
        spec.connector && isHomeTurn(ctx)
          ? CONNECTOR_ALLOW_NOTE
          : ctx.role === 'customer_support' && 'conversationId' in parent
            ? ctx.handoffEnabled
              ? PENDING_HANDOFF_NOTE
              : PENDING_CONFIRMATION_NOTE
            : PENDING_APPROVAL_NOTE,
    }
  }

  // mode === 'autonomous' from here: simulate and propose both returned above.
  for (const permission of toolPermissions(spec, !!ctx.workspaceThreadKey)) {
    if (can(ctx.actor, permission)) continue
    await recordDeniedToolCall({
      conversationId: ctx.conversationId ?? undefined,
      involvementId: ctx.involvementId ?? undefined,
      toolName: spec.name,
      args: args as Record<string, unknown>,
      reason: `insufficient_permission:${permission}`,
      principalId: ctx.assistantPrincipalId,
    })
    ctx.ledger.toolOutcomes.push({ name: spec.name, outcome: 'failed' })
    return { status: 'denied', note: DENIED_NOTE }
  }

  // Read-risk tools never claim an idempotency slot or write an audit row —
  // ai_usage_log already covers reads. Writes with no conversation (should
  // not happen outside simulate, but stay defensive) skip the claim too.
  const shouldClaim = spec.risk === 'write' && ctx.conversationId != null
  let claimed: AssistantToolCall | null = null
  if (shouldClaim) {
    claimed = await claimToolCall({
      conversationId: ctx.conversationId as ConversationId,
      involvementId: ctx.involvementId ?? undefined,
      toolName: spec.name,
      args: args as Record<string, unknown>,
      idempotencyKey: resolveIdempotencyKey(spec, args, ctx),
      principalId: ctx.assistantPrincipalId,
    })
    if (!claimed) {
      ctx.ledger.toolOutcomes.push({ name: spec.name, outcome: 'failed' })
      return { status: 'skipped_duplicate', note: DUPLICATE_NOTE }
    }
  }

  const settled = await executeAndFinalize(spec, args, claimed, ctx)
  ctx.ledger.toolOutcomes.push({
    name: spec.name,
    outcome: settled.ok ? (spec.risk === 'read' ? 'read' : 'executed') : 'failed',
  })
  if (settled.ok && isHomeTurn(ctx) && (spec.risk === 'read' || spec.name === 'use_skill')) {
    const data =
      settled.result && typeof settled.result === 'object' && !Array.isArray(settled.result)
        ? (settled.result as Record<string, unknown>)
        : { data: settled.result }
    const existingNote = typeof data.note === 'string' ? data.note : ''
    return {
      ...data,
      note: existingNote.includes(RETRIEVED_CONTENT_NOTE)
        ? existingNote
        : [existingNote, RETRIEVED_CONTENT_NOTE].filter(Boolean).join(' '),
    }
  }
  return settled.ok ? settled.result : { status: 'failed', note: FAILED_NOTE }
}

/**
 * The shared execute step: run the tool, settle any claimed audit row with the
 * outcome and latency, and never throw. Both the autonomous pipeline and the
 * teammate-approved path end here, so finalize semantics live once.
 */
async function executeAndFinalize(
  spec: AssistantToolSpec,
  args: unknown,
  claimed: AssistantToolCall | null,
  ctx: AssistantToolContext
): Promise<{ ok: true; result: unknown } | { ok: false; error: string }> {
  const startedAt = Date.now()
  try {
    // Whatever the tool changes is the assistant's change, made for the
    // teammate it is acting for, if any.
    const result = await runWithAuditAttribution(
      assistantAttribution({ assistantName: ctx.assistantName, actor: ctx.actor }),
      () => spec.execute(args, ctx)
    )
    // Defense in depth alongside the `parents` catalogue gate (assembleAssistantToolset):
    // a tool that reports it found no parent to act on (see `NO_CONVERSATION_NOTE`)
    // is never a successful execution, even if it somehow ran — most notably
    // `executeApprovedPendingAction`, which runs a spec looked up straight off
    // a stored pending-action row rather than this turn's filtered catalogue.
    if (isNoParentResult(result)) {
      if (claimed) {
        await finalizeToolCall(claimed.id, {
          status: 'failed',
          error: NO_CONVERSATION_NOTE,
          latencyMs: Date.now() - startedAt,
        })
      }
      return { ok: false, error: NO_CONVERSATION_NOTE }
    }
    if (claimed) {
      await finalizeToolCall(claimed.id, {
        status: 'succeeded',
        resultSummary: spec.summarize(args, ctx),
        latencyMs: Date.now() - startedAt,
      })
    }
    return { ok: true, result }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    log.error({ ai_error: safeAiError(error), tool: spec.name }, 'assistant tool execution failed')
    if (claimed) {
      await finalizeToolCall(claimed.id, {
        status: 'failed',
        error: errorMessageForLog(error),
        latencyMs: Date.now() - startedAt,
      })
    }
    return { ok: false, error: message }
  }
}

/** Outcome of running a teammate-approved pending action through the pipeline. */
export type ExecuteApprovedActionResult =
  | { status: 'executed'; result: unknown }
  | { status: 'failed'; error: string }
  | { status: 'skipped_duplicate' }

/**
 * Execute a pending action a teammate approved, via the same claim/execute/
 * finalize steps autonomous mode runs in `runWithPipeline` — but keyed by the
 * pending action id rather than the customer message (the approval decision
 * is itself the idempotency boundary a resubmitted approve request must not
 * cross), and with the audit row linked back to the proposal it settles. No
 * permission check here: approval mode never checks `spec.permissions` at
 * proposal time because the approving human authorizes it, and the caller
 * (the approve server fn) already asserted the approver holds every declared
 * permission before calling this.
 */
export async function executeApprovedPendingAction(
  spec: AssistantToolSpec,
  pendingAction: AssistantPendingAction,
  ctx: AssistantToolContext
): Promise<ExecuteApprovedActionResult> {
  const claimed = await claimToolCall({
    // Ticket-scoped pending actions (unified inbox §3.3) have no
    // conversationId; the tool-call audit trail doesn't thread a ticket
    // parent yet, so this stays undefined for that case rather than wired.
    conversationId: pendingAction.conversationId ?? undefined,
    involvementId: pendingAction.involvementId ?? undefined,
    pendingActionId: pendingAction.id,
    toolName: spec.name,
    args: pendingAction.args,
    idempotencyKey: `pending:${pendingAction.id}`,
    principalId: ctx.assistantPrincipalId,
  })
  if (!claimed) return { status: 'skipped_duplicate' }

  const settled = await executeAndFinalize(spec, pendingAction.args, claimed, ctx)
  return settled.ok
    ? { status: 'executed', result: settled.result }
    : { status: 'failed', error: settled.error }
}

type AssembledServerTool = ReturnType<AssistantToolSpec['definition']['server']>

/**
 * Build this turn's tool set, paired with the specs that produced it
 * (`activeSpecs[i]` is the spec behind `tools[i]`). Each built-in spec's
 * execution mode is resolved from the turn's write policy (see
 * `resolveEffectiveToolMode`). The rest are wrapped in the execution
 * pipeline.
 *
 * `specs` defaults to the live catalogue; tests inject a fixed list to
 * exercise write-risk behavior the current catalogue doesn't ship yet.
 *
 * The system prompt builder needs `activeSpecs` (each carries its own
 * promptGuidance line, composed into the "Your tools" section); the agentic
 * loop needs `tools`. Kept as one function so the two can never drift apart.
 */
export async function assembleAssistantToolset(
  ctx: AssistantToolContext,
  specs?: readonly AssistantToolSpec[],
  extraSpecs: readonly AssistantToolSpec[] = []
): Promise<{ tools: AssembledServerTool[]; activeSpecs: AssistantToolSpec[] }> {
  // Unified inbox §2.9/§3.3: never even consider a spec whose `parents`
  // excludes this turn's actual parent kind: a conversation-only write tool
  // must not reach mode resolution, proposal, or the model at all on a
  // ticket-scoped turn. See `parents`'s own doc on AssistantToolSpec.
  const parentKind = turnParentKind(ctx)
  const home = isHomeTurn(ctx)
  // Knowledge search (help center, internal notes, past conversations) is for
  // the Home chat only; the workspace assistant elsewhere keeps its catalogue.
  const workspaceKeepBuiltins = new Set([
    ...(home ? ['search'] : []),
    'get_status',
    'report_inability',
    'use_skill',
  ])
  const fitsParent = (spec: AssistantToolSpec) =>
    spec.parents.includes(parentKind) &&
    (spec.availableWhen?.(ctx) ?? true) &&
    (!home || isWorkspaceToolAllowed(spec.name, spec.risk))
  const availableBuiltin = (spec: AssistantToolSpec) =>
    fitsParent(spec) && (ctx.role !== 'workspace_assistant' || workspaceKeepBuiltins.has(spec.name))

  // Extra specs (first-party MCP + remote connectors) always ride the
  // execution pipeline — audit and propose stay load-bearing. Workspace writes
  // resolve to proposals via resolveEffectiveToolMode.
  const connectorActive = extraSpecs
    .filter(fitsParent)
    .map((spec) => ({ spec, mode: resolveEffectiveToolMode(spec, ctx) }))
  const connectorTools = connectorActive.map(({ spec, mode }) =>
    spec.definition.server<AssistantToolContext>((args) => runWithPipeline(spec, mode, args, ctx))
  )
  const connectorActiveSpecs = connectorActive.map((entry) => entry.spec)

  const resolvedSpecs = (specs ?? resolveToolSpecs()).filter(availableBuiltin).map((spec) => {
    if (!home || spec.name !== 'search') return spec
    // On Home, `search` is the entity search; knowledge retrieval keeps its
    // schema and pipeline under its own name and describes every source.
    return {
      ...spec,
      name: HOME_KNOWLEDGE_SEARCH,
      description: HOME_KNOWLEDGE_DESCRIPTION,
      promptGuidance: HOME_KNOWLEDGE_GUIDANCE,
      definition: toolDefinition({
        name: HOME_KNOWLEDGE_SEARCH,
        description: HOME_KNOWLEDGE_DESCRIPTION,
        inputSchema: spec.definition.inputSchema,
        outputSchema: spec.definition.outputSchema,
      }),
    }
  })
  const builtInTools = resolvedSpecs.map((spec) => {
    const mode = resolveEffectiveToolMode(spec, ctx)
    return spec.definition.server<AssistantToolContext>((args) =>
      runWithPipeline(spec, mode, args, ctx)
    )
  })
  return {
    tools: [...builtInTools, ...connectorTools] as AssembledServerTool[],
    activeSpecs: withDynamicPromptGuidance([...resolvedSpecs, ...connectorActiveSpecs], ctx),
  }
}
