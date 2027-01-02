/**
 * Structured (schema-validated) chat requests.
 *
 * The request goes out as `response_format: json_schema`. Some
 * OpenAI-compatible servers reached through a custom `OPENAI_BASE_URL` reject
 * that with a 400. On such a rejection the request is retried once as
 * `response_format: json_object` with the schema described in the system
 * prompt, and the base URL is remembered for the life of the process so later
 * calls go straight to the fallback. The result is validated with the caller's
 * zod schema on either path.
 *
 * Failures that are not a response_format rejection (network, 5xx, a model
 * answering off-schema) propagate untouched, so callers keep their existing
 * handling. The fallback's own parse and validation failures carry the same
 * `code`s `chat({ outputSchema })` uses, so `isStructuredOutputError` checks
 * in callers cover both paths.
 */
import { chat, type ChatMiddleware } from '@tanstack/ai'
import { openaiCompatibleText } from '@tanstack/ai-openai/compatible'
import { z } from 'zod'
import { config } from '@/lib/server/config'
import { logger } from '@/lib/server/logger'
import { safeAiError } from './safe-error'
import { stripCodeFences, structuredOutputProviderOptions } from './config'
import { outputBudgetOptions } from './output-budget'
import { oneShotChatOptions } from './chat-options'

const log = logger.child({ component: 'ai-structured-chat' })

/**
 * How far a `(base URL, model)` pair has had to fall back during this process:
 * `json_object` when the server rejected `json_schema`, `none` when it does not
 * implement `response_format` at all.
 */
type FallbackLevel = 'json_object' | 'none'
const fallbackLevels = new Map<string, FallbackLevel>()

/** Per-feature models share one base URL, and support differs by model. */
function fallbackKey(baseURL: string, model: string): string {
  return `${baseURL}\u0000${model}`
}

/** Test seam: forget which endpoints need a fallback. */
export function resetStructuredFallbackMemory(): void {
  fallbackLevels.clear()
}

interface ErrorShape {
  status?: number
  statusCode?: number
  param?: string
  message?: string
  error?: { param?: string; message?: string }
}

const RESPONSE_FORMAT_MENTION = /response_format|json_schema|json schema/i

/**
 * True when a provider refused the request because of its `response_format`
 * (the `json_schema` type in particular): a 400/422 whose `param` is
 * `response_format`, or whose message names `response_format` / `json_schema`.
 */
export function isResponseFormatRejection(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false
  const e = err as ErrorShape
  const status = e.status ?? e.statusCode
  if (status !== undefined && status !== 400 && status !== 422) return false
  if ((e.param ?? e.error?.param) === 'response_format') return true
  return RESPONSE_FORMAT_MENTION.test(`${e.message ?? ''} ${e.error?.message ?? ''}`)
}

/**
 * True when the server says the `response_format` parameter itself is not
 * implemented, as opposed to rejecting one of its types. A message that names
 * `json_schema` or `json_object` is about a type; a bare "unsupported
 * parameter: response_format" is about the parameter.
 */
export function rejectsResponseFormatEntirely(err: unknown): boolean {
  if (!isResponseFormatRejection(err)) return false
  const e = err as ErrorShape
  const text = `${e.message ?? ''} ${e.error?.message ?? ''}`
  if (/json_schema|json schema|json_object|json object/i.test(text)) return false
  return /response_format/i.test(text) || (e.param ?? e.error?.param) === 'response_format'
}

function structuredError(code: string, message: string): Error {
  return Object.assign(new Error(message), { code })
}

export interface StructuredChatInput<S extends z.ZodType> {
  model: string
  systemPrompts: string[]
  messages: Array<{ role: 'user' | 'assistant'; content: string }>
  schema: S
  maxTokens: number
  middleware?: ChatMiddleware[]
}

/**
 * `chat({ outputSchema })` uses the adapter's `structuredOutputStream` whenever
 * it exists, so every structured call goes out as `json_schema` + `stream: true`.
 * Some OpenAI-compatible servers (Cloudflare Workers AI, for one) ignore the
 * schema while streaming and return text such as `{"results":}` that never
 * parses. `AI_STRUCTURED_OUTPUT_STREAM=false` hides the streaming method, so
 * `chat()` falls back to the adapter's one-shot `structuredOutput` with
 * `stream: false`. Unset keeps today's behaviour.
 */
export function withStructuredOutputStreaming<A extends object>(
  adapter: A,
  streaming: boolean | undefined
): A {
  if (streaming !== false) return adapter
  return new Proxy(adapter, {
    get(target, prop, receiver) {
      if (prop === 'structuredOutputStream') return undefined
      return Reflect.get(target, prop, receiver)
    },
  })
}

export async function structuredChat<S extends z.ZodType>(
  input: StructuredChatInput<S>
): Promise<z.infer<S>> {
  const baseURL = config.openaiBaseUrl!
  const adapter = withStructuredOutputStreaming(
    openaiCompatibleText(input.model, { baseURL, apiKey: config.openaiApiKey! }),
    config.aiStructuredOutputStream
  )
  const common = {
    adapter,
    messages: input.messages,
    stream: false as const,
    ...(input.middleware ? { middleware: input.middleware } : {}),
  }

  const key = fallbackKey(baseURL, input.model)
  let level = fallbackLevels.get(key)

  if (!level) {
    try {
      return (await chat({
        ...oneShotChatOptions(),
        ...common,
        systemPrompts: input.systemPrompts,
        outputSchema: input.schema,
        modelOptions: {
          ...outputBudgetOptions(input.maxTokens),
          ...structuredOutputProviderOptions(),
        },
      } as never)) as z.infer<S>
    } catch (err) {
      if (!isResponseFormatRejection(err)) throw err
      level = rejectsResponseFormatEntirely(err) ? 'none' : 'json_object'
      fallbackLevels.set(key, level)
      log.warn(
        {
          base_url: URL.parse(baseURL)?.hostname,
          model: input.model,
          fallback: level,
          ai_error: safeAiError(err),
        },
        'provider rejected response_format json_schema; describing the schema in the prompt instead'
      )
    }
  }

  // A plain `stream: false` chat() resolves to `{ text, chunks }` since 1.0.
  const promptOnly = async (lvl: FallbackLevel): Promise<string> => {
    const { text } = await chat({
      ...oneShotChatOptions(),
      ...common,
      systemPrompts: [...input.systemPrompts, describeSchema(input.schema)],
      modelOptions: {
        ...outputBudgetOptions(input.maxTokens),
        ...(lvl === 'json_object' ? { response_format: { type: 'json_object' } } : {}),
        ...structuredOutputProviderOptions(),
      },
    })
    return text
  }

  let text: string
  try {
    text = await promptOnly(level!)
  } catch (err) {
    // A server that accepts json_schema's absence but also refuses json_object
    // does not implement the parameter; ask for JSON in the prompt alone.
    if (level !== 'json_object' || !isResponseFormatRejection(err)) throw err
    level = 'none'
    fallbackLevels.set(key, level)
    log.warn(
      {
        base_url: URL.parse(baseURL)?.hostname,
        model: input.model,
        fallback: level,
        ai_error: safeAiError(err),
      },
      'provider rejected response_format json_object; asking for JSON in the prompt alone'
    )
    text = await promptOnly(level)
  }

  const raw = typeof text === 'string' ? stripCodeFences(text.trim()).trim() : ''
  if (!raw) {
    throw structuredError('structured-output-missing-result', 'structured output was empty')
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw structuredError('structured-output-parse-failed', 'structured output was not valid JSON')
  }
  const result = input.schema.safeParse(parsed)
  if (!result.success) {
    throw structuredError(
      'structured-output-validation-failed',
      'structured output did not match the schema'
    )
  }
  return result.data
}

function describeSchema(schema: z.ZodType): string {
  return (
    'Respond with a single JSON object and nothing else (no prose, no code fences). ' +
    `It must conform to this JSON Schema:\n${JSON.stringify(z.toJSONSchema(schema))}`
  )
}
