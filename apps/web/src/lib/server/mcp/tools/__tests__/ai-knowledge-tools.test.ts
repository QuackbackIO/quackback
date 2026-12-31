/**
 * The AI knowledge MCP tools: the same item rule as the REST routes and the
 * settings page (the AI permission of every assistant an item is on now and
 * every one it is put on, within the credential's scopes), the text and
 * base64 uploads, and the read tools' results against their output schemas.
 * The services are fakes that, like the real ones, hand `authorize` the stored
 * availability under the row lock before they write.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createId } from '@quackback/ids'
import type { CallToolResult } from '@modelcontextprotocol/server'
import { readDocx } from '@/lib/server/content/docx-text'
import { checkedAgainstOutputSchema } from './output-schema-check'

type Sides = { agent: boolean; copilot: boolean }

const state = vi.hoisted(() => ({
  docs: [] as Array<Record<string, unknown> & { id: string; availability: Sides }>,
  snippets: [] as Array<Record<string, unknown> & { id: string; availability: Sides }>,
  writes: [] as Array<{ op: string; id?: string; input?: Record<string, unknown> }>,
  staleRead: {} as Record<string, Sides>,
  audits: [] as Array<{ tool: string; errorCode: string | null }>,
}))

vi.mock('@/lib/server/mcp/tool-call-audit', () => ({
  recordMcpToolCall: async (input: { tool: string; errorCode: string | null }) => {
    state.audits.push({ tool: input.tool, errorCode: input.errorCode })
  },
}))

/** The service's refusal: a status, no code. */
class FakeIngestError extends Error {
  constructor(
    message: string,
    readonly statusCode = 400
  ) {
    super(message)
  }
}

vi.mock('@/lib/server/domains/assistant/document-availability', () => ({
  getAssistantDocumentAvailability: async (id: string) =>
    state.staleRead[id] ?? state.docs.find((d) => d.id === id)?.availability ?? null,
  // One transaction: `authorize` under the lock, then both halves.
  updateAssistantDocument: async (
    id: string,
    patch: { title?: string; availability?: Sides },
    authorize?: (current: Sides) => void
  ) => {
    const doc = state.docs.find((d) => d.id === id)
    if (!doc) throw new FakeIngestError('Document not found.', 404)
    authorize?.(doc.availability)
    state.writes.push({ op: 'update', id, input: patch })
    if (patch.title !== undefined) doc.title = patch.title
    if (patch.availability) doc.availability = patch.availability
  },
}))

vi.mock('@/lib/server/domains/assistant/document-list', () => ({
  listAssistantDocuments: async (_now?: Date, only?: string) =>
    state.docs.filter((d) => !only || d.id === only),
}))

vi.mock('@/lib/server/domains/assistant/document.service', () => ({
  createAssistantDocumentFromBytes: async (input: {
    title?: string
    fileName: string
    mimeType: string
    bytes: Uint8Array
    availability: Sides
    createdById: string
    replaceId?: string
    authorize?: (current: Sides) => void
  }) => {
    if (input.replaceId) {
      const doc = state.docs.find((d) => d.id === input.replaceId)!
      input.authorize?.(doc.availability)
      state.writes.push({ op: 'replace', id: doc.id, input })
      return { id: doc.id, title: 'x', status: 'processing', fileVersion: 2 }
    }
    const id = createId('assistant_document')
    state.docs.unshift({
      id,
      title: input.title ?? input.fileName,
      fileName: input.fileName,
      mimeType: input.mimeType,
      status: 'processing',
      failureReason: null,
      byteSize: input.bytes.byteLength,
      pageCount: null,
      availability: input.availability,
      createdAt: new Date('2026-12-01T00:00:00Z'),
      updatedAt: new Date('2026-12-01T00:00:00Z'),
      uploadedBy: { id: input.createdById, name: 'Lead' },
    })
    state.writes.push({ op: 'create', id, input })
    return { id, title: 'x', status: 'processing', fileVersion: 1 }
  },
  deleteAssistantDocument: async (id: string, authorize?: (current: Sides) => void) => {
    const doc = state.docs.find((d) => d.id === id)
    if (!doc) return
    authorize?.(doc.availability)
    state.writes.push({ op: 'delete', id })
    state.docs = state.docs.filter((d) => d.id !== id)
  },
}))

vi.mock('@/lib/server/domains/assistant/snippet.service', () => ({
  listSnippets: async () => [...state.snippets],
  getSnippet: async (id: string) => state.snippets.find((s) => s.id === id) ?? null,
  createSnippet: async (input: Record<string, unknown> & { availability: Sides }) => {
    const row = {
      id: createId('assistant_snippet'),
      title: input.title,
      content: input.content,
      enabled: input.enabled ?? true,
      availability: input.availability,
      embedding: [0.5],
      createdAt: new Date('2026-12-01T00:00:00Z'),
      updatedAt: new Date('2026-12-01T00:00:00Z'),
    }
    state.snippets.unshift(row)
    state.writes.push({ op: 'create', id: row.id, input })
    return row
  },
  updateSnippet: async (
    id: string,
    patch: Record<string, unknown>,
    authorize?: (current: Sides) => void
  ) => {
    const row = state.snippets.find((s) => s.id === id)
    if (!row) return null
    authorize?.(row.availability)
    state.writes.push({ op: 'update', id, input: patch })
    for (const [key, value] of Object.entries(patch)) if (value !== undefined) row[key] = value
    return row
  },
  deleteSnippet: async (id: string, authorize?: (current: Sides) => void) => {
    const row = state.snippets.find((s) => s.id === id)
    if (!row) return
    authorize?.(row.availability)
    state.writes.push({ op: 'delete', id })
    state.snippets = state.snippets.filter((s) => s.id !== id)
  },
}))

import { registerAiKnowledgeTools } from '../ai-knowledge'
import type { McpAuthContext } from '../../types'

type Handler = (args: Record<string, unknown>) => Promise<CallToolResult>
interface Registered {
  handler: Handler
  annotations: { readOnlyHint?: boolean; destructiveHint?: boolean }
}

const BOTH = ['ai.customer.manage', 'ai.teammate.manage']
const TEAMMATE = ['ai.teammate.manage']
const ALL_SCOPES = ['read:feedback', 'write:feedback']

function tools(permissions: string[], scopes = ALL_SCOPES): Map<string, Registered> {
  const registered = new Map<string, Registered>()
  const fakeServer = {
    registerTool: (
      name: string,
      config: { annotations: Registered['annotations'] },
      handler: Handler
    ) => {
      registered.set(name, {
        handler: checkedAgainstOutputSchema(config, handler),
        annotations: config.annotations,
      })
    },
  }
  // An OAuth teammate: its permissions are its live, assignment-derived set.
  registerAiKnowledgeTools(
    fakeServer as never,
    {
      principalId: 'principal_lead',
      name: 'Lead',
      role: 'member',
      permissions: new Set(permissions),
      authMethod: 'oauth',
      scopes,
    } as unknown as McpAuthContext
  )
  return registered
}

const call = (
  permissions: string[],
  name: string,
  args: Record<string, unknown>,
  scopes = ALL_SCOPES
) => tools(permissions, scopes).get(name)!.handler(args)
const text = (result: CallToolResult) => (result.content[0] as { text: string }).text
const body = (result: CallToolResult) => JSON.parse(text(result))

function seedDoc(availability: Sides) {
  const doc = {
    id: createId('assistant_document'),
    title: 'Handbook',
    fileName: 'handbook.pdf',
    mimeType: 'application/pdf',
    status: 'ready',
    failureReason: null,
    byteSize: 1000,
    pageCount: 2,
    availability,
    createdAt: new Date('2026-11-01T00:00:00Z'),
    updatedAt: new Date('2026-11-01T00:00:00Z'),
    uploadedBy: null,
  }
  state.docs.push(doc)
  return doc
}

function seedSnippet(availability: Sides) {
  const row = {
    id: createId('assistant_snippet'),
    title: 'Refund window',
    content: 'Refunds within 30 days.',
    enabled: true,
    availability,
    embedding: [0.1],
    createdAt: new Date('2026-11-01T00:00:00Z'),
    updatedAt: new Date('2026-11-01T00:00:00Z'),
  }
  state.snippets.push(row)
  return row
}

beforeEach(() => {
  state.docs = []
  state.snippets = []
  state.writes = []
  state.staleRead = {}
  state.audits = []
})

describe('registration', () => {
  it('marks reads read-only, deletes destructive, and the rest as plain writes', () => {
    const registered = tools(BOTH)
    expect(registered.size).toBe(10)
    for (const [name, { annotations }] of registered) {
      if (name.startsWith('list_') || name.startsWith('get_')) {
        expect(annotations.readOnlyHint, name).toBe(true)
      } else {
        expect(annotations.readOnlyHint, name).toBe(false)
        expect(annotations.destructiveHint, name).toBe(name.startsWith('delete_'))
      }
    }
  })
})

describe('reads', () => {
  it('list and get documents and snippets for a teammate-only caller', async () => {
    const doc = seedDoc({ agent: true, copilot: false })
    const snippet = seedSnippet({ agent: false, copilot: true })
    const docs = await call(TEAMMATE, 'list_knowledge_documents', {})
    expect(body(docs)).toMatchObject({
      documents: [{ id: doc.id, availability: { agent: true, copilot: false } }],
      hasMore: false,
    })
    expect(body(await call(TEAMMATE, 'get_knowledge_document', { id: doc.id })).status).toBe(
      'ready'
    )
    const snippets = body(await call(TEAMMATE, 'list_knowledge_snippets', { limit: 1 }))
    expect(snippets.snippets[0]).not.toHaveProperty('embedding')
    expect(body(await call(TEAMMATE, 'get_knowledge_snippet', { id: snippet.id })).content).toBe(
      'Refunds within 30 days.'
    )
  })

  it('refuses a caller with no AI permission, and an unknown or malformed id', async () => {
    const refused = await call(['post.view_private'], 'list_knowledge_snippets', {})
    expect(refused.isError).toBe(true)
    expect(text(refused)).toContain("'ai.customer.manage' or 'ai.teammate.manage'")
    const write = await call(['post.create'], 'create_knowledge_snippet', {
      title: 'x',
      content: 'y',
    })
    expect(text(write)).toContain("'ai.customer.manage' or 'ai.teammate.manage'")
    for (const id of [createId('assistant_document'), 'post_nope']) {
      const missing = await call(BOTH, 'get_knowledge_document', { id })
      expect(missing.isError).toBe(true)
      expect(text(missing)).toContain('not found')
    }
  })
})

describe('snippets', () => {
  it('create defaults a teammate-only caller to Copilot only', async () => {
    const result = await call(TEAMMATE, 'create_knowledge_snippet', {
      title: 'Hours',
      content: 'Open 9 to 5.',
    })
    expect(result.isError).not.toBe(true)
    expect(body(result).availability).toEqual({ agent: false, copilot: true })
  })

  it('create refuses a teammate-only caller that asks for the Agent', async () => {
    const result = await call(TEAMMATE, 'create_knowledge_snippet', {
      title: 'Hours',
      content: 'Open 9 to 5.',
      availability: { agent: true, copilot: false },
    })
    expect(result.isError).toBe(true)
    expect(text(result)).toContain("'ai.customer.manage'")
    expect(state.writes).toEqual([])
  })

  it('create refuses a credential without write:feedback', async () => {
    const result = await call(
      BOTH,
      'create_knowledge_snippet',
      { title: 'Hours', content: 'Open 9 to 5.' },
      ['read:feedback']
    )
    expect(result.isError).toBe(true)
    expect(state.writes).toEqual([])
  })

  it('update and delete refuse a teammate-only caller on a snippet the Agent uses', async () => {
    const row = seedSnippet({ agent: true, copilot: true })
    const update = await call(TEAMMATE, 'update_knowledge_snippet', { id: row.id, title: 'x' })
    expect(update.isError).toBe(true)
    const del = await call(TEAMMATE, 'delete_knowledge_snippet', { id: row.id })
    expect(del.isError).toBe(true)
    expect(state.writes).toEqual([])
    expect(state.snippets).toHaveLength(1)
  })

  it('update refuses an empty change', async () => {
    const row = seedSnippet({ agent: true, copilot: true })
    const result = await call(BOTH, 'update_knowledge_snippet', { id: row.id })
    expect(result.isError).toBe(true)
    expect(text(result)).toContain('at least one')
    expect(state.writes).toEqual([])
  })

  it('a cursor that names no snippet is refused, not a restart', async () => {
    seedSnippet({ agent: true, copilot: true })
    const result = await call(BOTH, 'list_knowledge_snippets', {
      cursor: createId('assistant_snippet'),
    })
    expect(result.isError).toBe(true)
    expect(text(result)).toContain('Invalid cursor')
  })

  it('update and delete work for a caller holding both', async () => {
    const row = seedSnippet({ agent: true, copilot: true })
    const update = await call(BOTH, 'update_knowledge_snippet', {
      id: row.id,
      availability: { agent: false, copilot: true },
    })
    expect(body(update).availability).toEqual({ agent: false, copilot: true })
    const del = await call(BOTH, 'delete_knowledge_snippet', { id: row.id })
    expect(body(del)).toEqual({ id: row.id, deleted: true })
    expect(state.snippets).toEqual([])
  })
})

describe('documents', () => {
  it('upload from text saves a Word document the real reader can read', async () => {
    const result = await call(BOTH, 'upload_knowledge_document', {
      name: 'Shipping FAQ',
      text: 'We ship worldwide.\nOrders leave within 2 days & arrive <fast>.',
      availability: { agent: true, copilot: true },
    })
    expect(result.isError).not.toBe(true)
    expect(body(result)).toMatchObject({ title: 'Shipping FAQ', status: 'processing' })
    const input = state.writes[0].input as { bytes: Uint8Array; fileName: string; mimeType: string }
    expect(input.fileName).toBe('Shipping FAQ.docx')
    expect(input.mimeType).toBe(
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
    )
    expect(readDocx(input.bytes)).toEqual({
      text: 'We ship worldwide.\nOrders leave within 2 days & arrive <fast>.',
      readable: true,
    })
  })

  it('upload from text drops characters XML cannot hold, on every call', async () => {
    for (const name of ['One', 'Two']) {
      const result = await call(BOTH, 'upload_knowledge_document', {
        name,
        text: 'Bell\u0007 and\u0001 tab\tkept',
      })
      expect(result.isError).not.toBe(true)
    }
    for (const write of state.writes) {
      const input = write.input as { bytes: Uint8Array }
      expect(readDocx(input.bytes).text).toBe('Bell and tab\tkept')
    }
  })

  it('upload from text keeps very repetitive text over 1 MB readable', async () => {
    // Compressed, this would inflate far past the zip budget's ratio limit.
    const long = 'remboursé '.repeat(99_000).trim()
    const result = await call(BOTH, 'upload_knowledge_document', { name: 'Long', text: long })
    expect(result.isError).not.toBe(true)
    const input = state.writes[0].input as { bytes: Uint8Array }
    expect(readDocx(input.bytes)).toEqual({ text: long, readable: true })
  })

  it('upload from base64 takes a PDF by its bytes and refuses one over the cap', async () => {
    const pdf = Buffer.from('%PDF-1.7\nhello\n%%EOF', 'latin1').toString('base64')
    const ok = await call(BOTH, 'upload_knowledge_document', {
      name: 'policy.pdf',
      contentBase64: pdf,
    })
    expect(ok.isError).not.toBe(true)
    expect(state.writes[0].input).toMatchObject({ mimeType: 'application/pdf' })

    const big = Buffer.alloc(3 * 1024 * 1024 + 1, 0x25).toString('base64')
    const refused = await call(BOTH, 'upload_knowledge_document', {
      name: 'big.pdf',
      contentBase64: big,
    })
    expect(refused.isError).toBe(true)
    expect(text(refused)).toContain('/api/v1/ai/documents')

    const notADoc = await call(BOTH, 'upload_knowledge_document', {
      name: 'a.txt',
      contentBase64: Buffer.from('hello').toString('base64'),
    })
    expect(notADoc.isError).toBe(true)
    expect(state.writes).toHaveLength(1)
  })

  it('upload from text refuses text whose document passes the upload cap', async () => {
    // Every line is a paragraph: a short text, a large document.
    const result = await call(BOTH, 'upload_knowledge_document', {
      name: 'Blank',
      text: '\n'.repeat(900_000),
    })
    expect(result.isError).toBe(true)
    expect(text(result)).toContain('max')
    expect(state.writes).toEqual([])
  })

  it('replace takes the file only: a title or availability with replace_id is refused', async () => {
    const doc = seedDoc({ agent: true, copilot: true })
    for (const extra of [{ title: 'New' }, { availability: { agent: true, copilot: true } }]) {
      const result = await call(BOTH, 'upload_knowledge_document', {
        name: 'v2',
        text: 'New text',
        replace_id: doc.id,
        ...extra,
      })
      expect(result.isError).toBe(true)
      expect(text(result)).toContain('update_knowledge_document')
    }
    expect(state.writes).toEqual([])
  })

  it('a document service refusal is a client error in the audit, not an internal one', async () => {
    const result = await call(BOTH, 'update_knowledge_document', {
      id: createId('assistant_document'),
      title: 'x',
    })
    expect(result.isError).toBe(true)
    expect(text(result)).toContain('NOT_FOUND')
    expect(state.audits).toEqual([{ tool: 'update_knowledge_document', errorCode: 'NOT_FOUND' }])
  })

  it('upload needs exactly one of text and contentBase64', async () => {
    const neither = await call(BOTH, 'upload_knowledge_document', { name: 'x' })
    expect(neither.isError).toBe(true)
    const both = await call(BOTH, 'upload_knowledge_document', {
      name: 'x',
      text: 'a',
      contentBase64: 'YQ==',
    })
    expect(both.isError).toBe(true)
    expect(state.writes).toEqual([])
  })

  it('upload refuses a teammate-only caller that puts a document on the Agent', async () => {
    const result = await call(TEAMMATE, 'upload_knowledge_document', {
      name: 'FAQ',
      text: 'Hello',
      availability: { agent: true, copilot: true },
    })
    expect(result.isError).toBe(true)
    expect(state.writes).toEqual([])
  })

  it('replace keeps the availability and is checked under the row lock', async () => {
    const doc = seedDoc({ agent: true, copilot: true })
    state.staleRead[doc.id] = { agent: false, copilot: true }
    const refused = await call(TEAMMATE, 'upload_knowledge_document', {
      name: 'v2',
      text: 'New text',
      replace_id: doc.id,
    })
    expect(refused.isError).toBe(true)
    expect(state.writes).toEqual([])

    state.staleRead = {}
    const ok = await call(BOTH, 'upload_knowledge_document', {
      name: 'v2',
      text: 'New text',
      replace_id: doc.id,
    })
    expect(ok.isError).not.toBe(true)
    expect(state.writes[0].input).toMatchObject({
      replaceId: doc.id,
      availability: { agent: true, copilot: true },
    })
  })

  it('update and delete are checked under the row lock', async () => {
    const doc = seedDoc({ agent: true, copilot: true })
    state.staleRead[doc.id] = { agent: false, copilot: true }
    const rename = await call(TEAMMATE, 'update_knowledge_document', { id: doc.id, title: 'x' })
    expect(rename.isError).toBe(true)
    const off = await call(TEAMMATE, 'update_knowledge_document', {
      id: doc.id,
      availability: { agent: false, copilot: false },
    })
    expect(off.isError).toBe(true)
    const del = await call(TEAMMATE, 'delete_knowledge_document', { id: doc.id })
    expect(del.isError).toBe(true)
    expect(state.writes).toEqual([])
    expect(state.docs).toHaveLength(1)
  })

  it('update renames and sets availability for a caller holding both; delete removes it', async () => {
    const doc = seedDoc({ agent: false, copilot: true })
    const update = await call(BOTH, 'update_knowledge_document', {
      id: doc.id,
      title: 'Staff handbook',
      availability: { agent: true, copilot: true },
    })
    expect(body(update)).toMatchObject({
      title: 'Staff handbook',
      availability: { agent: true, copilot: true },
    })
    // Both halves in one write.
    expect(state.writes).toEqual([
      {
        op: 'update',
        id: doc.id,
        input: { title: 'Staff handbook', availability: { agent: true, copilot: true } },
      },
    ])
    const del = await call(BOTH, 'delete_knowledge_document', { id: doc.id })
    expect(body(del)).toEqual({ id: doc.id, deleted: true })
    expect(state.docs).toEqual([])
  })
})
