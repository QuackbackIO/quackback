/**
 * The request/response sample a probe keeps for people investigating a
 * failure: the method, the URL with userinfo removed and query values
 * redacted, the status line, an allowlist of response headers and the first
 * 1 KiB of the body. Request headers are never kept, and any secret header
 * value the target echoes back is scrubbed.
 */
export const SAMPLE_EXCERPT_BYTES = 1024

/** Response headers that help explain a failure and carry no credentials. */
const SAMPLE_RESPONSE_HEADERS = [
  'age',
  'cache-control',
  'content-encoding',
  'content-length',
  'content-type',
  'date',
  'location',
  'retry-after',
  'server',
  'via',
] as const

const REDACTED = '[redacted]'

export interface ProbeSample {
  method: string
  url: string
  statusLine: string | null
  headers: Record<string, string>
  bodyExcerpt: string
}

/**
 * The URL without userinfo or fragment, every query value replaced. A
 * relative URL (a `Location` header) is resolved against `base`.
 */
export function redactUrl(raw: string, base?: string): string {
  let url: URL
  try {
    url = new URL(raw, base)
  } catch {
    return ''
  }
  url.username = ''
  url.password = ''
  url.hash = ''
  if (url.search) {
    const redacted = new URLSearchParams()
    for (const key of url.searchParams.keys()) redacted.append(key, 'redacted')
    url.search = redacted.toString()
  }
  return url.toString()
}

function scrub(text: string, secrets: readonly string[]): string {
  let out = text
  for (const secret of secrets) {
    if (secret.length >= 4) out = out.split(secret).join(REDACTED)
  }
  return out
}

/** The first 1 KiB of `text` (or a buffer), cut on a UTF-8 character boundary. */
export function bodyExcerpt(body: Buffer | string): string {
  const bytes = typeof body === 'string' ? Buffer.from(body) : body
  if (bytes.length <= SAMPLE_EXCERPT_BYTES) return bytes.toString('utf8')
  let end = SAMPLE_EXCERPT_BYTES
  // Step back over continuation bytes (10xxxxxx) to the start of the character.
  while (end > 0 && (bytes[end] & 0xc0) === 0x80) end--
  return bytes.subarray(0, end).toString('utf8')
}

export function buildProbeSample(input: {
  method: string
  url: string
  statusLine: string | null
  responseHeaders: Record<string, string | string[] | undefined>
  body: Buffer | null
  secrets: readonly string[]
}): ProbeSample {
  const headers: Record<string, string> = {}
  for (const name of SAMPLE_RESPONSE_HEADERS) {
    const value = input.responseHeaders[name]
    if (value === undefined) continue
    const text = Array.isArray(value) ? value.join(', ') : value
    headers[name] =
      name === 'location' ? redactUrl(text, input.url) || REDACTED : scrub(text, input.secrets)
  }
  return {
    method: input.method,
    url: redactUrl(input.url),
    statusLine: input.statusLine,
    headers,
    bodyExcerpt: input.body ? bodyExcerpt(scrub(input.body.toString('utf8'), input.secrets)) : '',
  }
}
