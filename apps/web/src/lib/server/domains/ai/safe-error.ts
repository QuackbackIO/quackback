import { DomainException } from '@/lib/shared/errors'

// Provider errors can contain the full prompt, output, credentials and request
// headers. Copy only bounded diagnostics, never the error itself.
const CODE_CLASSES = new Map([
  ['structured-output-parse-failed', 'invalid_output'],
  ['structured-output-validation-failed', 'invalid_output'],
  ['structured-output-missing-result', 'invalid_output'],
  ['non_conformant_output', 'invalid_output'],
  ['empty_terminal_reply', 'invalid_output'],
  ['invalid_request_error', 'invalid_request'],
  ['model_not_found', 'invalid_request'],
  ['context_length_exceeded', 'invalid_request'],
  ['invalid_api_key', 'auth'],
  ['insufficient_quota', 'quota'],
  ['rate_limit_exceeded', 'rate_limited'],
  ['content_filter', 'content_filtered'],
  ['content_policy_violation', 'content_filtered'],
  ['ETIMEDOUT', 'timeout'],
  ['ECONNRESET', 'network'],
  ['ECONNREFUSED', 'network'],
  ['ENOTFOUND', 'network'],
])

export function safeAiProvider(provider: unknown) {
  return provider === 'openai' || provider === 'openai-compatible' ? provider : undefined
}

function errorClass(name: unknown, status: number | undefined, message: unknown): string {
  if (name === 'ZodError' || name === 'AssistantCompletionError') return 'invalid_output'
  if (name === 'AbortError') return 'aborted'
  if (name === 'TimeoutError' || status === 408 || status === 504) return 'timeout'
  if (status === 401 || status === 403) return 'auth'
  if (status === 429) return 'rate_limited'
  if (status && status >= 500) return 'upstream_5xx'
  if (status && status >= 400) return 'upstream_4xx'
  // A streamed RUN_ERROR can arrive with just a message.
  if (typeof message === 'string') {
    if (/\b429\b|rate.limit|too many requests/i.test(message)) return 'rate_limited'
    if (/\b5\d\d\b/.test(message)) return 'upstream_5xx'
    if (/timeout|timed out|ETIMEDOUT/i.test(message)) return 'timeout'
    if (/ECONNRESET|ENOTFOUND|socket hang up|fetch failed/i.test(message)) return 'network'
  }
  return 'unknown'
}

export function safeAiErrorSummary(error: unknown) {
  const e = error as {
    name?: unknown
    status?: unknown
    statusCode?: unknown
    code?: unknown
    error?: { code?: unknown }
    requestID?: unknown
    message?: unknown
  } | null
  try {
    const value = e?.status ?? e?.statusCode
    const status =
      typeof value === 'number' && Number.isInteger(value) && value >= 400 && value <= 599
        ? value
        : undefined
    const rawCode = e?.code ?? e?.error?.code
    const code =
      typeof rawCode === 'string' &&
      (CODE_CLASSES.has(rawCode) ||
        /^[a-z][a-z_]{2,40}$/.test(rawCode) ||
        /^E[A-Z]{3,20}$/.test(rawCode))
        ? rawCode
        : undefined
    const name = e?.name
    const id = e?.requestID
    return {
      class: CODE_CLASSES.get(code ?? '') ?? errorClass(name, status, e?.message),
      status,
      code,
      request_id: typeof id === 'string' && /^req_[a-f0-9]{32}$/i.test(id) ? id : undefined,
      name:
        typeof name === 'string' && /^[A-Za-z][A-Za-z0-9_]{0,60}$/.test(name) ? name : undefined,
    }
  } catch {
    // A throwing SDK accessor must not mask the original failure.
    return { class: 'unknown' }
  }
}

function stackFrames(error: unknown) {
  if (!(error instanceof Error)) return
  const stack = error.stack
  // A multiline message may itself contain plausible "at" lines. Only read
  // frames after the complete header, and stop before any appended cause.
  const header = Error.prototype.toString.call(error) + '\n'
  if (!stack?.startsWith(header)) return

  const frames: string[] = []
  for (const line of stack.slice(header.length).split('\n', 20)) {
    const frame = line.trim()
    if (!frame.startsWith('at ')) break
    const local = frame.replace(/file:\/\/(?=\/)/, '').replace(/[?#].*?(?=:\d+:\d+\)?$|$)/, '')
    if (local.length > 512 || local.includes('//')) continue
    if (!/^at (?:[\w.$<> ]+ \()?(?:node:)?[\w@./+-]+:\d+:\d+\)?$/.test(local)) continue
    frames.push(local)
    if (frames.length === 5) break
  }
  return frames.length ? frames : undefined
}

export function safeAiError(error: unknown, provider?: string) {
  const summary = safeAiErrorSummary(error)
  try {
    return {
      ...summary,
      provider: safeAiProvider(provider),
      stack: stackFrames(error),
    }
  } catch {
    return { ...summary, provider: undefined, stack: undefined }
  }
}

// Jobs and server functions log the thrown error, including its cause.
export function rethrowSafeAiError(error: unknown): never {
  // Our own errors have texts we wrote, and callers check for them.
  if (error instanceof DomainException) throw error
  const { name = 'Error', status, code, stack } = safeAiError(error)
  const safe = Object.assign(new Error('AI request failed'), { name, status, code })
  if (stack) safe.stack = [`${name}: ${safe.message}`, ...stack.map((f) => `    ${f}`)].join('\n')
  throw safe
}
