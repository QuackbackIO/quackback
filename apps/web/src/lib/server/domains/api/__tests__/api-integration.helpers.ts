/**
 * Shared helpers for API integration tests.
 */

export const BASE_URL = process.env.API_BASE_URL || 'http://localhost:3000/api/v1'
export const API_KEY = process.env.API_KEY || ''
export const MEMBER_API_KEY = process.env.MEMBER_API_KEY || ''
// Without local API fixtures these suites must register as skipped. Returning
// early inside each test otherwise counts requests that were never sent.
const required = process.env.REQUIRE_LIVE_API === 'true'
const skip = process.env.SKIP_INTEGRATION === 'true'
export const SKIP_INTEGRATION = !required && (skip || !API_KEY)

export function requireLiveApi() {
  if (skip) throw new Error('Cannot combine SKIP_INTEGRATION with REQUIRE_LIVE_API')
  if (!API_KEY) throw new Error('Live API tests require API_KEY')
}

// Helper to make API calls with a specific key (defaults to admin API_KEY)
export async function apiWith(
  method: string,
  path: string,
  body?: unknown,
  key?: string
): Promise<{ status: number; data: unknown }> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${key ?? API_KEY}`,
  }

  const res = await fetch(`${BASE_URL}${path}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
  })

  let data: unknown = null
  if (res.status !== 204) {
    try {
      data = await res.json()
    } catch {
      data = null
    }
  }

  return { status: res.status, data }
}

// Helper to make API calls using the admin API_KEY
export async function api(
  method: string,
  path: string,
  body?: unknown
): Promise<{ status: number; data: unknown }> {
  return apiWith(method, path, body, API_KEY)
}

export interface TestState {
  testBoardId: string | null
  testPostId: string | null
  createdIds: { posts: string[]; boards: string[]; tags: string[]; roadmaps: string[] }
}

export function createTestState(): TestState {
  return {
    testBoardId: null,
    testPostId: null,
    createdIds: { posts: [], boards: [], tags: [], roadmaps: [] },
  }
}

export async function seededId(path: '/boards' | '/posts') {
  // Other live suites can concurrently create and remove fixtures. Prefer
  // the oldest seed rows. Boards are returned in name order, without pagination.
  const endpoint = path === '/posts' ? '/posts?sort=oldest' : path
  const { status, data } = await api('GET', endpoint)
  if (status !== 200) throw new Error(`API test setup failed on GET ${path} (HTTP ${status})`)
  const rows = (data as { data?: Array<{ id: string; createdAt: string }> } | null)?.data
  const id =
    path === '/boards'
      ? rows?.toSorted((a, b) => a.createdAt.localeCompare(b.createdAt))[0]?.id
      : rows?.[0]?.id
  if (!id) throw new Error(`Live API tests require seeded data in ${path}`)
  return id
}

// Once a live run is requested, a server or fixture failure must fail the
// suite. The API tests use the local db:seed boards and posts.
export async function checkServerAndSetup(state: TestState): Promise<void> {
  requireLiveApi()
  state.testBoardId = await seededId('/boards')
  state.testPostId = await seededId('/posts')
}

// Keep child collections before parents. A failed cleanup should never leave
// later fixtures unattempted or mark a run with leftover data as successful.
const cleanupOrder = [
  'posts',
  'tags',
  'roadmaps',
  'boards',
  'help-center/articles',
  'help-center/categories',
  'webhooks',
  'users',
] as const

export async function cleanupCreatedResources(
  createdIds: Partial<Record<(typeof cleanupOrder)[number], string[]>>
): Promise<void> {
  const failures: string[] = []
  for (const collection of cleanupOrder) {
    for (const id of createdIds[collection] ?? []) {
      const path = `/${collection}/${id}`
      try {
        const { status } = await api('DELETE', path)
        if (status !== 204) failures.push(`${path} (HTTP ${status})`)
      } catch {
        failures.push(`${path} (request failed)`)
      }
    }
  }
  if (failures.length) throw new Error(`API test cleanup failed for ${failures.join(', ')}`)
}
