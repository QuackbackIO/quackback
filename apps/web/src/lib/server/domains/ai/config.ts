/**
 * AI configuration and client management.
 *
 * Talks to any OpenAI-compatible endpoint (direct provider, a model gateway,
 * or a local server) declared via OPENAI_BASE_URL. There is no implicit
 * endpoint default: AI is off unless both the API key and base URL are set,
 * and each feature additionally requires a configured model (see ./models).
 */

import OpenAI from 'openai'
import { config } from '@/lib/server/config'
import { logger } from '@/lib/server/logger'

const log = logger.child({ component: 'ai-config' })

/**
 * Deliberately process-wide, not per-workspace.
 *
 * The client is constructed from the API key and base URL alone, both of which
 * come from the environment; no workspace value reaches it, and no request
 * attaches per-caller headers to it. Partitioning it would open one upstream
 * connection pool per workspace for a client every workspace would configure
 * identically. Whether a workspace may use AI at all is a separate decision
 * belonging to the caller, not to whether a client object exists.
 */
let openai: OpenAI | null = null

/**
 * Whether an AI client can be constructed. Requires BOTH an API key and an
 * explicit base URL — there is no implicit provider default (see #180).
 */
export function isAiClientConfigured(
  apiKey: string | undefined,
  baseUrl: string | undefined
): boolean {
  return Boolean(apiKey) && Boolean(baseUrl)
}

/**
 * Get the OpenAI-compatible client instance, or `null` when AI is not
 * configured. This is the single client guard for all AI functionality.
 * Callers handle `null` by returning early, falling back to a non-AI path,
 * or throwing `UnrecoverableError` (BullMQ workers).
 */
export function getOpenAI(): OpenAI | null {
  if (!isAiClientConfigured(config.openaiApiKey, config.openaiBaseUrl)) return null
  if (!openai) {
    openai = new OpenAI({
      apiKey: config.openaiApiKey,
      baseURL: config.openaiBaseUrl,
    })
  }
  return openai
}

interface AiConfigSnapshot {
  apiKey: string | undefined
  baseUrl: string | undefined
  chatModel: string | undefined
  embeddingModel: string | undefined
}

/**
 * Pure check for half-configured AI: returns human-readable warnings.
 * Silent when AI is fully off (nothing set) or correctly configured.
 */
export function collectAiConfigWarnings(snap: AiConfigSnapshot): string[] {
  const warnings: string[] = []
  // Key set but no endpoint → the client can't start; the old implicit
  // provider default is gone (see #180).
  if (snap.apiKey && !snap.baseUrl) {
    warnings.push(
      'AI disabled: OPENAI_API_KEY is set but OPENAI_BASE_URL is empty. Set OPENAI_BASE_URL to your provider or gateway endpoint.'
    )
  }
  // Note: this checks role defaults only; a config that sets just a per-feature
  // override (e.g. AI_SUMMARY_MODEL) without a role default will still log this,
  // even though that one feature is enabled. Logs-only, so acceptable.
  if (snap.apiKey && snap.baseUrl && !snap.chatModel && !snap.embeddingModel) {
    warnings.push(
      'AI endpoint configured but no models set; all AI features are disabled. Set AI_CHAT_MODEL and/or AI_EMBEDDING_MODEL.'
    )
  }
  return warnings
}

/** Log AI config warnings once at boot. Never throws. */
export function validateAiConfig(): void {
  const warnings = collectAiConfigWarnings({
    apiKey: config.openaiApiKey,
    baseUrl: config.openaiBaseUrl,
    chatModel: config.aiChatModel,
    embeddingModel: config.aiEmbeddingModel,
  })
  for (const w of warnings) log.warn({ warning: w }, 'ai config warning')
}

/** Strip markdown code fences that some models wrap around JSON responses. */
export function stripCodeFences(text: string): string {
  return text.replace(/^```(?:json)?\s*\n?/i, '').replace(/\n?```\s*$/i, '')
}

/**
 * Extra request-body options that keep a strict structured-output request
 * (`response_format: json_schema`) reliable when the endpoint is OpenRouter.
 * OpenRouter fans a single model out across many upstream providers, only some
 * of which enforce the schema; the rest accept the parameter but may answer in
 * free-form prose, so the structured request silently degrades and fails to
 * parse. `require_parameters` restricts routing to providers that support every
 * parameter in the request, the schema included. Returns nothing for any other
 * endpoint, where a direct provider, gateway, or local server would reject or
 * ignore an unknown `provider` field.
 *
 * Caveat: `require_parameters` gates on EVERY request parameter, so each must be
 * one the upstream providers advertise. Cap output with `max_tokens`, not
 * `max_completion_tokens`: no OpenRouter provider lists the latter, so pairing
 * it with this option routes to zero endpoints (a 404 "no endpoints found").
 * `outputBudgetOptions` (./output-budget) picks the right field per endpoint.
 *
 * `AI_REQUIRE_PARAMETERS=false` disables the gate. Escape hatch for models
 * whose providers don't advertise `response_format` at all — with the gate on,
 * every structured request to such a model 404s; with it off, the request goes
 * through unconstrained and output quality rests on prompt hardening and the
 * salvage parsers. Leave unset unless a model has no schema-capable provider.
 */
export function structuredOutputProviderOptions(): {
  provider?: { require_parameters: true }
} {
  return config.openaiBaseUrl?.includes('openrouter.ai') && config.aiRequireParameters !== false
    ? { provider: { require_parameters: true } }
    : {}
}

/**
 * Hide reasoning tokens on the OpenRouter wire.
 *
 * Same shape as {@link structuredOutputProviderOptions}: an explicit boolean
 * on an OpenRouter-only extra. Unset is off — `require_parameters` 404s
 * models whose providers do not advertise `reasoning` (GLM 5.3 Flash). Set
 * `AI_REASONING_EXCLUDE=true` for reasoning models such as DeepSeek v4 Flash,
 * whose json_schema streams otherwise prefix thinking as whitespace and kill
 * Ask AI. Callers that must round-trip `reasoning_details` (Quackback AI's tool loop)
 * should skip this helper.
 */
export function reasoningExcludeProviderOptions(): { reasoning?: { exclude: true } } {
  return config.openaiBaseUrl?.includes('openrouter.ai') && config.aiReasoningExclude === true
    ? { reasoning: { exclude: true } }
    : {}
}

const REASONING_EFFORTS = new Set(['low', 'high', 'max', 'medium', 'minimal'])

/**
 * OpenRouter `reasoning.effort` for models that cannot disable thinking.
 * Unset leaves the provider default.
 */
export function reasoningEffortProviderOptions(): { reasoning?: { effort: string } } {
  const effort = config.aiReasoningEffort?.trim().toLowerCase()
  if (!effort || !REASONING_EFFORTS.has(effort) || !config.openaiBaseUrl?.includes('openrouter.ai'))
    return {}
  return { reasoning: { effort } }
}

/** `AI_EMBEDDING_ZERO_PAD`: pad narrower provider embeddings to the column width. */
export function embeddingZeroPadEnabled(): boolean {
  return config.aiEmbeddingZeroPad === true
}
