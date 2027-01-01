/**
 * The one AI call every translation feature makes: inbox messages, workflow
 * (bot) messages, feedback posts and changelog drafts.
 *
 * A `chat()` call with a zod output schema, the usage-logging middleware and a
 * fresh thread id, on the feature's own model dial (models.ts). Callers wrap
 * any untrusted text in their prompt with injection-guard.ts's
 * `wrapUntrustedText` before passing it here.
 *
 * The AI allowance is applied per call by one of two policies:
 * - `'count'`: the call is counted and always made. Once the allowance is
 *   used up, the log gets one warning per pipeline step per allowance window.
 *   For translations a conversation needs to stay readable.
 * - `'stop'`: once the allowance is used up, no new call is made and
 *   `AiAllowanceExhaustedError` is thrown. For translations a visitor
 *   triggers, where cached results still show.
 */
import { chat } from '@tanstack/ai'
import { openaiCompatibleText } from '@tanstack/ai-openai/compatible'
import type { z } from 'zod'
import { config } from '@/lib/server/config'
import { isAiClientConfigured, structuredOutputProviderOptions } from './config'
import { createUsageLoggingMiddleware } from './usage-middleware'
import { getAiBudgetStatus } from './ai-budget'
import { getChatModel, type ChatFeature } from './models'
import { oneShotChatOptions } from './chat-options'
import { abortControllerFor } from './abort'
import { WorkspaceKeyedCache } from '@/lib/server/workspaces/workspace-keyed'
import { logger } from '@/lib/server/logger'

const log = logger.child({ component: 'translate-call' })

/** How a translation call treats the workspace's AI allowance. */
export type AllowancePolicy = 'count' | 'stop'

/** Thrown by a `'stop'` call when the AI allowance is used up. No call was made. */
export class AiAllowanceExhaustedError extends Error {
  constructor(readonly resumeAt: Date) {
    super('AI allowance used up')
    this.name = 'AiAllowanceExhaustedError'
  }
}

/** Allowance windows already warned about, per workspace, by pipeline step. */
const overAllowanceWarned = new WorkspaceKeyedCache<true>(1_000)

/**
 * Whether the workspace is past its AI allowance, for a `'count'` feature.
 * Logs one warning per pipeline step per allowance window. A failed read
 * answers false: the answer is advisory and never stands in the way of a
 * translation.
 */
export async function translationOverAllowance(
  pipelineStep: string,
  label: string
): Promise<boolean> {
  let status: Awaited<ReturnType<typeof getAiBudgetStatus>>
  try {
    status = await getAiBudgetStatus()
  } catch (err) {
    log.warn({ err, pipeline_step: pipelineStep }, `${label}: AI allowance check failed`)
    return false
  }
  if (!status.exhausted) return false
  const windowKey = status.window.start.toISOString()
  const warnedKey = `${pipelineStep}:${windowKey}`
  if (!overAllowanceWarned.has(warnedKey)) {
    overAllowanceWarned.set(warnedKey, true)
    log.warn(
      {
        pipeline_step: pipelineStep,
        used: status.used,
        cap: status.cap,
        window_kind: status.window.kind,
        window_start: windowKey,
      },
      `${label} running past the AI allowance`
    )
  }
  return true
}

export interface TranslateCallInput<T> {
  /** The model dial the call rides (models.ts). */
  feature: ChatFeature
  /** The `ai_usage_log` pipeline step. */
  pipelineStep: string
  /** Names the feature in log lines, e.g. "inbox translation". */
  label: string
  allowance: AllowancePolicy
  system: string
  user: string
  /** Extra usage-log metadata (ids, stage, target language). */
  metadata?: Record<string, unknown>
  outputSchema: z.ZodType<T>
  /** Cancels the call, e.g. on a send-time deadline. */
  signal?: AbortSignal
}

/** Whether the feature's model is configured and not switched off. */
export function translationModelFor(feature: ChatFeature): string | null {
  const model = getChatModel(feature)
  if (!isAiClientConfigured(config.openaiApiKey, config.openaiBaseUrl) || !model) return null
  return model
}

/**
 * Make one translation call. Returns null when AI is not configured or the
 * feature's dial is off; callers decide whether that is a silent skip or a
 * failure. Throws when the call fails or the response does not match
 * `outputSchema`, and, under the `'stop'` policy, `AiAllowanceExhaustedError`
 * once the allowance is used up.
 */
export async function callTranslationModel<T>(input: TranslateCallInput<T>): Promise<T | null> {
  const model = translationModelFor(input.feature)
  if (!model) return null

  if (input.allowance === 'stop') {
    const status = await getAiBudgetStatus()
    if (status.exhausted) throw new AiAllowanceExhaustedError(status.window.end)
  } else {
    await translationOverAllowance(input.pipelineStep, input.label)
  }

  const usage = createUsageLoggingMiddleware({
    pipelineStep: input.pipelineStep,
    model,
    metadata: input.metadata ?? {},
  })
  // chat() cannot infer the structured-output type through the generic
  // `z.ZodType<T>` (it resolves to `unknown`); the schema the caller passed
  // is the T contract.
  const result = await chat({
    ...oneShotChatOptions(),
    adapter: openaiCompatibleText(model, {
      baseURL: config.openaiBaseUrl!,
      apiKey: config.openaiApiKey!,
    }),
    systemPrompts: [input.system],
    messages: [{ role: 'user', content: input.user }],
    outputSchema: input.outputSchema,
    stream: false,
    modelOptions: { ...structuredOutputProviderOptions() },
    middleware: [usage],
    abortController: abortControllerFor(input.signal),
  })
  // An allowance read right after this call must see it: wait for its usage row.
  await usage.settled()
  return result as T
}
