/**
 * Deterministic AI attribute classification (AI-ATTRIBUTES-PARITY-SPEC.md
 * Phase 1). Unlike Quackback AI's `set_attribute` tool (best-effort, only fires when
 * the model elects to call it mid-turn), this is a dedicated classification
 * pass: ONE structured-output chat call classifies every `ai_detect=true`
 * select definition against the conversation transcript, at defined "job
 * done" moments (handoff, assistant close, inactivity close, teammate close)
 * rather than depending on tool-call luck. Phase 2 adds a fifth moment,
 * `live_recheck` — every inbound customer message, while Quackback AI is
 * participating, when a LIVE workflow condition references an AI attribute
 * (the assistant orchestrator's cost gate) — narrowed via `restrictToKeys` to
 * just the attributes that gate actually references, never the full
 * catalogue.
 *
 * Writes go through the shared attribute writer with
 * `src: 'ai'`, so the existing precedence rule (AI never overwrites a
 * non-AI value) applies unchanged. A result that would just reproduce the
 * value already on record is skipped before ever calling the writer (churn
 * avoidance — also keeps a re-classification at a later moment from spamming
 * the timeline with a no-op note).
 *
 * Every APPLIED write's reasoning is recorded as ONE combined internal note
 * per classification run (mirrors `appendAssistantHandoffNote` /
 * `appendAssistantPendingActionNote` in conversation.service.ts — an
 * agent-authored, inbox-only `conversation_messages` row — the established
 * durable-timeline mechanism for Quackback AI's automated actions). Authored under
 * `ensureAssistantPrincipal()` + `quinnActor`'s bounded identity, never a raw
 * service principal.
 *
 * Gated, in order: a configured AI
 * client + `classification` chat model (the same isAiClientConfigured()/getChatModel()
 * guard the other pipeline classifiers use — sentiment, quality-gate — rather
 * than importing the much larger assistant runtime module just for its
 * equivalent `isAssistantConfigured` check); `enforceAiTokenBudget()`; and at
 * least one enabled definition (narrowed to `detectOnClose` for the
 * `teammate_close` trigger). Every failure path (misconfiguration, a
 * malformed model response, a provider error) is caught and logged here —
 * this never throws into a caller, all of which invoke it fire-and-forget or
 * in a best-effort try/catch of their own.
 */
import { insertAssistantNote } from '../conversation/assistant-note'
import { db, conversations, eq, type Transaction } from '@/lib/server/db'
import type { ConversationId, PrincipalId } from '@quackback/ids'
import { config } from '@/lib/server/config'
import { isAiClientConfigured } from '@/lib/server/domains/ai/config'
import { getChatModel } from '@/lib/server/domains/ai/models'
import { enforceAiTokenBudget } from '@/lib/server/domains/settings/tier-enforce'
import { TierLimitError } from '@/lib/server/errors/tier-limit-error'
import { loadConversationThread } from '@/lib/server/domains/assistant/assistant.thread'
import { ensureAssistantPrincipal } from '@/lib/server/domains/assistant/assistant.principal'
import { quinnActor } from '@/lib/server/domains/assistant/assistant.actor'
import { publishAgentConversationEvent } from '@/lib/server/realtime/conversation-channels'
import { toMessageDTO } from '@/lib/server/messages/message-core'
import { authorFromInput } from '@/lib/server/domains/conversation/conversation.query'
import { readAttributeValue } from '@/lib/shared/conversation/attribute-values'
import { safeAiError } from '@/lib/server/domains/ai/safe-error'
import { logger } from '@/lib/server/logger'
import { listConversationAttributes } from './conversation-attribute.service'
import { applyAiClassification, attributeChangeActor } from './set-attribute.service'
import { maybeCloseConversationIfSpamClassified, type ClassifiedOption } from './close-if-spam'
import type { ConversationAttribute } from './conversation-attribute.types'
import {
  runClassificationCall,
  TRANSCRIPT_CHAR_BUDGET,
  type ClassificationDefinitionInput,
} from './classification-core'

const log = logger.child({ component: 'ai-attribute-classification' })

/** The moments classification runs (AI-ATTRIBUTES-PARITY-SPEC.md §3). */
export type ClassificationTrigger =
  'handoff' | 'assistant_closed' | 'inactivity' | 'teammate_close' | 'live_recheck'

export interface ClassifyAttributesOptions {
  trigger: ClassificationTrigger
  /**
   * Narrow classification to just these keys (Phase 2 live re-check's cost
   * gate — only the attributes a live workflow condition actually
   * references, not every `ai_detect` definition). Applied as an
   * intersection with the per-trigger filter below (e.g. `teammate_close`'s
   * `detectOnClose` narrowing), never in place of it. Omit to classify every
   * enabled definition, as before.
   */
  restrictToKeys?: readonly string[]
}

/** One definition's classified outcome this run — only ever an APPLIED write (see module doc). */
export interface ClassificationOutcome {
  key: string
  applied: boolean
  reasoning: string
}

/** Render the transcript as plain "Customer:"/"Agent:" lines, bounded by TRANSCRIPT_CHAR_BUDGET
 *  (imported from classification-core.ts — shared with the preview harness). */
function buildClassificationTranscript(
  messages: readonly { senderType: string; content: string | null }[]
): string {
  const lines: string[] = []
  for (const m of messages) {
    if (m.senderType === 'system') continue
    const content = m.content?.trim()
    if (!content) continue
    lines.push(`${m.senderType === 'visitor' ? 'Customer' : 'Agent'}: ${content}`)
  }
  const transcript = lines.join('\n')
  return transcript.length > TRANSCRIPT_CHAR_BUDGET
    ? transcript.slice(0, TRANSCRIPT_CHAR_BUDGET) + '\n\n[truncated]'
    : transcript
}

/** Adapt a registry definition to the classification core's structural input shape. */
function toClassificationDefinitionInput(
  definitions: readonly ConversationAttribute[]
): ClassificationDefinitionInput[] {
  return definitions.map((d) => ({
    key: d.key,
    label: d.label,
    description: d.description,
    options: (d.options ?? []).map((o) => ({
      id: o.id,
      label: o.label,
      description: o.description ?? null,
    })),
  }))
}

/** One applied change, for the combined audit note. */
interface AppliedChange {
  label: string
  optionLabel: string
  reasoning: string
}

async function recordClassificationNote(
  tx: Transaction,
  conversationId: ConversationId,
  author: { principalId: PrincipalId; displayName: string },
  applied: readonly AppliedChange[]
) {
  const lines = applied.map((a) => `- Set ${a.label} → ${a.optionLabel}: ${a.reasoning}`)
  const content = ['Quackback AI classified this conversation:', ...lines].join('\n')
  const message = await insertAssistantNote(
    conversationId,
    author.principalId,
    content,
    undefined,
    tx
  )
  return () => {
    const messageDTO = toMessageDTO(message, authorFromInput(author), author.principalId)
    publishAgentConversationEvent({ kind: 'message', conversationId, message: messageDTO })
  }
}

/**
 * Classify a conversation's enabled attributes and write through the shared
 * writer. Returns the outcomes for writes that actually landed (an invalid,
 * churn-skipped, or precedence-blocked result never appears in the returned
 * array — see the module doc). Never throws.
 */
export async function classifyConversationAttributes(
  conversationId: ConversationId,
  opts: ClassifyAttributesOptions
): Promise<ClassificationOutcome[]> {
  let timer: ReturnType<typeof setTimeout> | undefined
  async function classify(signal?: AbortSignal): Promise<ClassificationOutcome[]> {
    const model = getChatModel('classification')
    if (!isAiClientConfigured(config.openaiApiKey, config.openaiBaseUrl) || !model) return []
    // A teammate's test thread spends no AI tokens.
    const { isTestConversation } = await import('@/lib/server/test-data')
    if (await isTestConversation(conversationId)) return []

    try {
      await enforceAiTokenBudget()
    } catch (err) {
      if (err instanceof TierLimitError) {
        log.info(
          { conversationId, trigger: opts.trigger },
          'attribute classification skipped: ai token budget exceeded'
        )
        return []
      }
      throw err
    }

    const enabled = await listConversationAttributes({ aiDetectOnly: true })
    let definitions =
      opts.trigger === 'teammate_close' ? enabled.filter((d) => d.detectOnClose) : enabled
    if (opts.restrictToKeys) {
      const allow = new Set(opts.restrictToKeys)
      definitions = definitions.filter((d) => allow.has(d.key))
    }
    if (definitions.length === 0) return []

    const messages = await loadConversationThread(conversationId)
    const transcript = buildClassificationTranscript(messages)
    if (!transcript) return []

    const [row] = await db
      .select({ customAttributes: conversations.customAttributes })
      .from(conversations)
      .where(eq(conversations.id, conversationId))
      .limit(1)
    const currentAttributes = (row?.customAttributes ?? {}) as Record<string, unknown>

    signal?.throwIfAborted()
    const results = await runClassificationCall({
      signal,
      model,
      definitions: toClassificationDefinitionInput(definitions),
      transcript,
      usageMetadata: { conversationId, trigger: opts.trigger },
    })
    // The limit is for the provider. Once it has answered, save the values,
    // their note and a spam close together instead of stopping halfway.
    signal?.throwIfAborted()
    clearTimeout(timer)
    if (results.length === 0) return []

    const defsByKey = new Map(definitions.map((d) => [d.key, d]))
    const changes = results.filter(
      ({ key, optionId }) =>
        defsByKey.has(key) && (readAttributeValue(currentAttributes[key])?.v ?? null) !== optionId
    )
    if (!changes.length) return []
    const assistant = await ensureAssistantPrincipal()
    const author = {
      principalId: quinnActor(assistant.id).principalId!,
      displayName: 'Quackback AI',
    }
    const actor = await attributeChangeActor('ai')
    const outcomes: ClassificationOutcome[] = []
    const publish = await db.transaction(async (tx) => {
      const appliedChanges: AppliedChange[] = []
      const appliedForClose: ClassifiedOption[] = []
      for (const { key, optionId, reasoning } of changes) {
        // A teammate may have chosen the same option during classification.
        if (!(await applyAiClassification(conversationId, key, optionId, { tx, actor }))) continue
        const def = defsByKey.get(key)!
        outcomes.push({ key, applied: true, reasoning })
        const optionLabel =
          optionId === null
            ? '(cleared)'
            : ((def.options ?? []).find((o) => o.id === optionId)?.label ?? optionId)
        appliedChanges.push({ label: def.label, optionLabel, reasoning })
        appliedForClose.push({ key, optionId, optionLabel })
      }
      if (!appliedChanges.length) return
      const notify = await recordClassificationNote(tx, conversationId, author, appliedChanges)
      await maybeCloseConversationIfSpamClassified(conversationId, appliedForClose, tx)
      return notify
    })
    try {
      publish?.()
    } catch (err) {
      log.warn({ err, conversationId }, 'failed to publish classification note')
    }
    return outcomes
  }

  try {
    if (opts.trigger !== 'handoff') return await classify()

    // Bound the wait for the provider, including retries. A provider that
    // ignores cancellation must not hold the queue slot or write later.
    const controller = new AbortController()
    const timeout = Promise.withResolvers<never>()
    timer = setTimeout(() => {
      const error = new Error('Handoff classification timed out')
      controller.abort(error)
      timeout.reject(error)
    }, 30_000)
    return await Promise.race([classify(controller.signal), timeout.promise])
  } catch (err) {
    log.error(
      { ai_error: safeAiError(err), conversationId, trigger: opts.trigger },
      'attribute classification failed'
    )
    return []
  } finally {
    clearTimeout(timer)
  }
}
