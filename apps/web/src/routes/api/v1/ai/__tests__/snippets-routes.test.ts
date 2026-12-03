/**
 * The /api/v1/ai/snippets routes: the scope and AI-permission gates, the item
 * rule (the permission of every assistant a snippet is on now and every one it
 * is put on), the shapes, and the 404s. The snippet service is a fake that, like
 * the real one, hands `authorize` the stored availability before it writes.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createId } from '@quackback/ids'

type Sides = { agent: boolean; copilot: boolean }
interface Row {
  id: string
  title: string
  content: string
  enabled: boolean
  availability: Sides
  embedding: number[] | null
  audience: string
  createdById: string | null
  createdAt: Date
  updatedAt: Date
}

const state = vi.hoisted(() => ({
  scopes: null as string[] | null,
  permissions: [] as string[],
  rows: [] as Row[],
  writes: [] as Array<{ op: string; id?: string; input?: unknown }>,
}))

vi.mock('@/lib/server/domains/api/auth', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/domains/api/auth')>()),
  withApiKeyAuth: async () => ({
    apiKey: { id: 'api_key_1', name: 'CI', kind: 'workspace', scopes: state.scopes },
    principalId: 'principal_key',
    role: 'member',
    permissions: new Set(state.permissions),
  }),
}))

vi.mock('@/lib/server/domains/assistant/snippet.service', () => ({
  listSnippets: async () => [...state.rows],
  getSnippet: async (id: string) => state.rows.find((r) => r.id === id) ?? null,
  createSnippet: async (input: {
    title: string
    content: string
    availability: Sides
    enabled?: boolean
    createdById?: string
  }) => {
    state.writes.push({ op: 'create', input })
    const row: Row = {
      id: createId('assistant_snippet'),
      title: input.title,
      content: input.content,
      enabled: input.enabled ?? true,
      availability: input.availability,
      embedding: [0.1, 0.2],
      audience: 'all',
      createdById: input.createdById ?? null,
      createdAt: new Date('2026-12-01T00:00:00Z'),
      updatedAt: new Date('2026-12-01T00:00:00Z'),
    }
    state.rows.unshift(row)
    return row
  },
  updateSnippet: async (id: string, patch: Partial<Row>, authorize?: (current: Sides) => void) => {
    const row = state.rows.find((r) => r.id === id)
    if (!row) return null
    authorize?.(row.availability)
    state.writes.push({ op: 'update', id, input: patch })
    for (const [key, value] of Object.entries(patch)) {
      if (value !== undefined) (row as unknown as Record<string, unknown>)[key] = value
    }
    return row
  },
  deleteSnippet: async (id: string, authorize?: (current: Sides) => void) => {
    const row = state.rows.find((r) => r.id === id)
    if (!row) return
    authorize?.(row.availability)
    state.writes.push({ op: 'delete', id })
    state.rows = state.rows.filter((r) => r.id !== id)
  },
}))

import { Route as CollectionRoute } from '../snippets/index'
import { Route as ItemRoute } from '../snippets/$snippetId'

type Handler = (ctx: { request: Request; params?: Record<string, string> }) => Promise<Response>
const collection = (CollectionRoute.options.server as { handlers: Record<string, Handler> })
  .handlers
const item = (ItemRoute.options.server as { handlers: Record<string, Handler> }).handlers

const BASE = 'http://localhost/api/v1/ai/snippets'
const json = (method: string, body: unknown, url = BASE) =>
  new Request(url, {
    method,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })

const BOTH = ['ai.customer.manage', 'ai.teammate.manage']
const TEAMMATE = ['ai.teammate.manage']

function seed(availability: Sides, title = 'Refund window'): Row {
  const row: Row = {
    id: createId('assistant_snippet'),
    title,
    content: 'Refunds within 30 days.',
    enabled: true,
    availability,
    embedding: [0.3],
    audience: 'all',
    createdById: null,
    createdAt: new Date('2026-11-01T00:00:00Z'),
    updatedAt: new Date('2026-11-01T00:00:00Z'),
  }
  state.rows.push(row)
  return row
}

beforeEach(() => {
  state.scopes = null
  state.permissions = BOTH
  state.rows = []
  state.writes = []
})

describe('GET /ai/snippets', () => {
  it('lists snippets with availability and without embeddings, paged by cursor', async () => {
    const first = seed({ agent: true, copilot: false }, 'A')
    seed({ agent: false, copilot: true }, 'B')
    const res = await collection.GET({ request: new Request(`${BASE}?limit=1`) })
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.data).toEqual([
      {
        id: first.id,
        title: 'A',
        content: 'Refunds within 30 days.',
        enabled: true,
        availability: { agent: true, copilot: false },
        createdAt: '2026-11-01T00:00:00.000Z',
        updatedAt: '2026-11-01T00:00:00.000Z',
      },
    ])
    expect(body.meta.pagination).toEqual({ cursor: first.id, hasMore: true, total: 2 })
    const next = await collection.GET({
      request: new Request(`${BASE}?limit=1&cursor=${body.meta.pagination.cursor}`),
    })
    const page2 = await next.json()
    expect(page2.data.map((s: { title: string }) => s.title)).toEqual(['B'])
    expect(page2.meta.pagination.hasMore).toBe(false)
  })

  it('answers 400 for a cursor that names no snippet, or one of another type', async () => {
    seed({ agent: true, copilot: true })
    for (const cursor of [createId('assistant_snippet'), createId('assistant_document')]) {
      expect(
        (await collection.GET({ request: new Request(`${BASE}?cursor=${cursor}`) })).status
      ).toBe(400)
    }
  })

  it('lets a read-only key with either AI permission read', async () => {
    state.scopes = ['read:feedback']
    state.permissions = TEAMMATE
    expect((await collection.GET({ request: new Request(BASE) })).status).toBe(200)
  })

  it('refuses a key without read:feedback, and one with no AI permission', async () => {
    state.scopes = ['read:chat']
    expect((await collection.GET({ request: new Request(BASE) })).status).toBe(403)
    state.scopes = null
    state.permissions = ['post.view_private']
    expect((await collection.GET({ request: new Request(BASE) })).status).toBe(403)
  })
})

describe('POST /ai/snippets', () => {
  it('creates a snippet on every assistant the key manages when none is asked for', async () => {
    const res = await collection.POST({
      request: json('POST', { title: 'Hours', content: 'Open 9 to 5.' }),
    })
    expect(res.status).toBe(201)
    const body = await res.json()
    expect(body.data.availability).toEqual({ agent: true, copilot: true })
    expect(body.data).not.toHaveProperty('embedding')
    expect(state.writes[0]).toMatchObject({
      op: 'create',
      input: { createdById: 'principal_key' },
    })
  })

  it('defaults a teammate-only key to Copilot only', async () => {
    state.permissions = TEAMMATE
    const res = await collection.POST({
      request: json('POST', { title: 'Hours', content: 'Open 9 to 5.' }),
    })
    expect(res.status).toBe(201)
    expect((await res.json()).data.availability).toEqual({ agent: false, copilot: true })
  })

  it('refuses a teammate-only key that asks for the Agent, writing nothing', async () => {
    state.permissions = TEAMMATE
    const res = await collection.POST({
      request: json('POST', {
        title: 'Hours',
        content: 'Open 9 to 5.',
        availability: { agent: true, copilot: true },
      }),
    })
    expect(res.status).toBe(403)
    expect((await res.json()).error.message).toContain('ai.customer.manage')
    expect(state.writes).toEqual([])
  })

  it('refuses a read-only key, even one whose creator holds both AI permissions', async () => {
    state.scopes = ['read:feedback']
    const res = await collection.POST({
      request: json('POST', { title: 'Hours', content: 'Open 9 to 5.' }),
    })
    expect(res.status).toBe(403)
    expect(state.writes).toEqual([])
  })

  it('refuses a bad body with 400', async () => {
    expect((await collection.POST({ request: json('POST', { title: 'x' }) })).status).toBe(400)
    expect(
      (await collection.POST({ request: json('POST', { title: 'x', content: 'y'.repeat(2001) }) }))
        .status
    ).toBe(400)
    expect(state.writes).toEqual([])
  })
})

describe('GET /ai/snippets/:id', () => {
  it('answers with one snippet, 404 for an unknown or malformed id', async () => {
    const row = seed({ agent: true, copilot: true })
    const ok = await item.GET({
      request: new Request(`${BASE}/${row.id}`),
      params: { snippetId: row.id },
    })
    expect(ok.status).toBe(200)
    expect((await ok.json()).data.id).toBe(row.id)

    const unknown = createId('assistant_snippet')
    expect(
      (await item.GET({ request: new Request(BASE), params: { snippetId: unknown } })).status
    ).toBe(404)
    expect(
      (await item.GET({ request: new Request(BASE), params: { snippetId: 'post_nope' } })).status
    ).toBe(404)
  })
})

describe('PATCH /ai/snippets/:id', () => {
  it('updates the snippet and its availability', async () => {
    const row = seed({ agent: false, copilot: true })
    const res = await item.PATCH({
      request: json('PATCH', {
        content: 'Refunds within 60 days.',
        availability: { agent: true, copilot: true },
      }),
      params: { snippetId: row.id },
    })
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.data).toMatchObject({
      content: 'Refunds within 60 days.',
      availability: { agent: true, copilot: true },
    })
  })

  it('refuses a teammate-only key on a snippet the Agent uses, writing nothing', async () => {
    state.permissions = TEAMMATE
    const row = seed({ agent: true, copilot: true })
    const res = await item.PATCH({
      request: json('PATCH', { title: 'Changed' }),
      params: { snippetId: row.id },
    })
    expect(res.status).toBe(403)
    expect(state.writes).toEqual([])
    expect(row.title).toBe('Refund window')
  })

  it('refuses a teammate-only key that turns the Agent on', async () => {
    state.permissions = TEAMMATE
    const row = seed({ agent: false, copilot: true })
    const res = await item.PATCH({
      request: json('PATCH', { availability: { agent: true, copilot: true } }),
      params: { snippetId: row.id },
    })
    expect(res.status).toBe(403)
    expect(state.writes).toEqual([])
  })

  it('lets a teammate-only key change a Copilot-only snippet', async () => {
    state.permissions = TEAMMATE
    const row = seed({ agent: false, copilot: true })
    const res = await item.PATCH({
      request: json('PATCH', { enabled: false }),
      params: { snippetId: row.id },
    })
    expect(res.status).toBe(200)
    expect((await res.json()).data.enabled).toBe(false)
  })

  it('refuses a customer-only key on a snippet Copilot uses', async () => {
    state.permissions = ['ai.customer.manage']
    const row = seed({ agent: true, copilot: true })
    const res = await item.PATCH({
      request: json('PATCH', { title: 'Changed' }),
      params: { snippetId: row.id },
    })
    expect(res.status).toBe(403)
    expect((await res.json()).error.message).toContain('ai.teammate.manage')
    expect(state.writes).toEqual([])
  })

  it('refuses an empty update with 400, writing nothing', async () => {
    const row = seed({ agent: true, copilot: true })
    const res = await item.PATCH({ request: json('PATCH', {}), params: { snippetId: row.id } })
    expect(res.status).toBe(400)
    expect(state.writes).toEqual([])
  })

  it('answers 404 for an unknown snippet and 400 for an unknown field', async () => {
    const unknown = createId('assistant_snippet')
    expect(
      (await item.PATCH({ request: json('PATCH', { title: 'x' }), params: { snippetId: unknown } }))
        .status
    ).toBe(404)
    const row = seed({ agent: true, copilot: true })
    expect(
      (
        await item.PATCH({
          request: json('PATCH', { audience: 'all' }),
          params: { snippetId: row.id },
        })
      ).status
    ).toBe(400)
  })
})

describe('DELETE /ai/snippets/:id', () => {
  it('deletes a snippet with 204', async () => {
    const row = seed({ agent: true, copilot: true })
    const res = await item.DELETE({
      request: new Request(`${BASE}/${row.id}`, { method: 'DELETE' }),
      params: { snippetId: row.id },
    })
    expect(res.status).toBe(204)
    expect(state.rows).toEqual([])
  })

  it('refuses a teammate-only key on a snippet the Agent uses, deleting nothing', async () => {
    state.permissions = TEAMMATE
    const row = seed({ agent: true, copilot: false })
    const res = await item.DELETE({
      request: new Request(`${BASE}/${row.id}`, { method: 'DELETE' }),
      params: { snippetId: row.id },
    })
    expect(res.status).toBe(403)
    expect(state.rows).toHaveLength(1)
  })

  it('refuses a read-only key and answers 404 for an unknown snippet', async () => {
    const row = seed({ agent: false, copilot: true })
    state.scopes = ['read:feedback']
    expect(
      (
        await item.DELETE({
          request: new Request(BASE, { method: 'DELETE' }),
          params: { snippetId: row.id },
        })
      ).status
    ).toBe(403)
    state.scopes = null
    expect(
      (
        await item.DELETE({
          request: new Request(BASE, { method: 'DELETE' }),
          params: { snippetId: createId('assistant_snippet') },
        })
      ).status
    ).toBe(404)
    expect(state.rows).toHaveLength(1)
  })
})
