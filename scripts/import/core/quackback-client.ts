/**
 * Quackback API HTTP client for imports
 *
 * Handles authentication, import mode header, rate limiting awareness,
 * and retry with exponential backoff.
 */

interface QuackbackClientOptions {
  baseUrl: string
  apiKey: string
  /** Enable import mode (suppresses side effects, higher rate limit) */
  importMode?: boolean
  /** Delay between requests in ms (default: 30) */
  delayMs?: number
}

type Pagination = { cursor: string | null; hasMore: boolean }

/** Stop the entire batch. Continuing could write records with the wrong author or date. */
export class StopImportError extends Error {}

export function workspaceOrigin(value: string): string {
  const invalid =
    'Provide an HTTPS workspace origin without credentials, path, query or fragment. Use HTTP only on loopback.'
  if (!/^https?:\/\/[^/?#\\@\s]+\/?$/i.test(value)) throw Error(invalid)
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw Error(invalid)
  }
  if (url.protocol !== 'https:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))
    throw Error(invalid)
  return url.origin
}

interface ApiResponse<T = unknown> {
  data: T
  pagination?: Pagination
  meta?: { pagination?: Pagination }
}

export class QuackbackClient {
  private baseUrl: string
  private apiKey: string
  private importMode: boolean
  private delayMs: number
  private lastRequestAt = 0

  constructor(options: QuackbackClientOptions) {
    this.baseUrl = workspaceOrigin(options.baseUrl)
    this.apiKey = options.apiKey
    this.importMode = options.importMode ?? true
    this.delayMs = options.delayMs ?? 30
  }

  /**
   * Make a POST request to the Quackback API
   */
  async post<T>(path: string, body: Record<string, unknown> = {}): Promise<T> {
    return this.request<T>('POST', path, body)
  }

  /**
   * Make a GET request to the Quackback API
   */
  async get<T>(path: string, params?: Record<string, string>): Promise<T> {
    const url = new URL(`${this.baseUrl}${path}`)
    if (params) {
      for (const [key, value] of Object.entries(params)) {
        if (value !== undefined) url.searchParams.set(key, value)
      }
    }
    return this.request<T>('GET', url.pathname + url.search)
  }

  /**
   * Paginate a GET endpoint, collecting all items
   */
  async listAll<T>(path: string, params: Record<string, string> = {}): Promise<T[]> {
    const items: T[] = []
    const seen = new Set<string>()
    let cursor: string | undefined

    while (true) {
      const queryParams: Record<string, string> = { ...params, limit: '100' }
      if (cursor) {
        queryParams.cursor = cursor
        // Newer servers can reject a stale cursor. Older ones ignore this
        // option, so retain the client-side checks for malformed pages.
        if (path === '/api/v1/posts') queryParams.strictCursor = 'true'
      }

      const response = await this.get<ApiResponse<T[]> | T[]>(path, queryParams)
      const data = Array.isArray(response) ? response : response.data
      if (!Array.isArray(data)) throw Error('Expected a list from ' + path)
      items.push(...data)

      // Quackback returns pagination under `meta.pagination`; some endpoints
      // (or older shapes) put it at the top level. Check both.
      const pagination = Array.isArray(response)
        ? undefined
        : (response.meta?.pagination ?? response.pagination)
      if (pagination === undefined || pagination?.hasMore === false) break
      if (pagination?.hasMore !== true)
        throw Error('Incomplete list from ' + path + '. Invalid pagination metadata.')
      if (
        !data.length ||
        typeof pagination.cursor !== 'string' ||
        !pagination.cursor ||
        seen.has(pagination.cursor)
      )
        throw Error('Incomplete list from ' + path + '. Check server pagination before importing.')
      seen.add(pagination.cursor)
      cursor = pagination.cursor
    }

    return items
  }

  private async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    await this.rateLimit()

    if (!path.startsWith('/api/v1/') || path.includes('\\'))
      throw Error('Expected a local Quackback API path.')
    const url = this.baseUrl + path
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${this.apiKey}`,
    }
    if (this.importMode) {
      headers['X-Import-Mode'] = 'true'
      headers['X-Require-Import-Mode'] = 'true'
    }

    let lastError: Error | null = null
    let retryDelay: number | undefined
    for (let attempt = 0; attempt < 5; attempt++) {
      if (attempt > 0) {
        const backoff = Math.min(1000 * 2 ** attempt, 30000)
        const jitter = backoff * (0.5 + Math.random())
        await new Promise((r) => setTimeout(r, retryDelay ?? jitter))
        retryDelay = undefined
      }

      const response = await fetch(url, {
        method,
        headers,
        redirect: 'error',
        signal: AbortSignal.timeout(60000),
        ...(body ? { body: JSON.stringify(body) } : {}),
      })

      if (response.status === 429) {
        const retryAfter = response.headers.get('Retry-After')
        await response.body?.cancel()
        if (retryAfter) {
          const ms = /^\d+$/.test(retryAfter)
            ? Number(retryAfter) * 1000
            : Date.parse(retryAfter) - Date.now()
          if (ms > 2147483647) throw Error(`Rate limited (429) on ${method} ${path}. Retry later.`)
          if (Number.isFinite(ms)) retryDelay = Math.max(0, ms)
        }
        lastError = new Error(`Rate limited (429) on ${method} ${path}`)
        continue
      }

      if (response.status >= 500) {
        await response.body?.cancel()
        // The server may have committed before the response failed. These
        // older write endpoints have no idempotency token.
        if (method !== 'GET')
          throw Error(
            `Server error ${response.status} on ${method} ${path}. Check the destination before retrying this write.`
          )
        lastError = new Error(`Server error ${response.status} on ${method} ${path}`)
        continue
      }

      if (!response.ok) {
        await response.body?.cancel()
        if (this.importMode && (response.status === 401 || response.status === 403)) {
          throw new StopImportError(
            'Quackback API error ' +
              response.status +
              '. Import stopped. Check the API key, its scopes and current admin access before resuming.'
          )
        }
        throw Error(`Quackback API error ${response.status} on ${method} ${path.split('?')[0]}`)
      }

      return (await response.json()) as T
    }

    throw lastError ?? new Error(`Failed after 5 attempts: ${method} ${path}`)
  }

  private async rateLimit(): Promise<void> {
    const now = Date.now()
    const elapsed = now - this.lastRequestAt
    if (elapsed < this.delayMs) {
      await new Promise((r) => setTimeout(r, this.delayMs - elapsed))
    }
    this.lastRequestAt = Date.now()
  }
}
