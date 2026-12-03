/**
 * The /api/v1/ai/documents routes: the gates, the item rule on upload,
 * rename, availability, replace and delete, the raw-body upload and its
 * refusals, and the shapes. The document services are fakes that, like the
 * real ones, hand `authorize` the stored availability before they write, and
 * answer a refusal with their own error (a status, no code).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createId } from '@quackback/ids'

type Sides = { agent: boolean; copilot: boolean }
interface Doc {
  id: string
  title: string
  fileName: string
  mimeType: string
  status: 'processing' | 'ready' | 'failed'
  failureReason: string | null
  byteSize: number | null
  pageCount: number | null
  availability: Sides
  replacementFileName: string | null
  replacementFailure: string | null
  createdAt: Date
  updatedAt: Date
  uploadedBy: { id: string; name: string | null } | null
}

const state = vi.hoisted(() => ({
  scopes: null as string[] | null,
  permissions: [] as string[],
  docs: [] as Doc[],
  writes: [] as Array<{ op: string; id?: string; input?: Record<string, unknown> }>,
  /** What the early, unlocked read sees when it differs from the row (a change in between). */
  staleRead: {} as Record<string, Sides>,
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

vi.mock('@/lib/server/domains/assistant/document-availability', () => ({
  getAssistantDocumentAvailability: async (id: string) =>
    state.staleRead[id] ?? state.docs.find((d) => d.id === id)?.availability ?? null,
  // Like the real one: one transaction, `authorize` under the lock before either half is written.
  updateAssistantDocument: async (
    id: string,
    patch: { title?: string; availability?: Sides },
    authorize?: (current: Sides) => void
  ) => {
    const doc = state.docs.find((d) => d.id === id)
    if (!doc) {
      // The real one throws the service's not-found refusal from its row lock.
      const { DocumentIngestError } =
        await import('@/lib/server/domains/assistant/document.service')
      throw new DocumentIngestError('Document not found.', 404)
    }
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

vi.mock('@/lib/server/domains/assistant/document.service', () => {
  class DocumentIngestError extends Error {
    constructor(
      message: string,
      readonly statusCode = 400
    ) {
      super(message)
    }
  }
  const locked = (id: string, authorize?: (current: Sides) => void) => {
    const doc = state.docs.find((d) => d.id === id)
    if (!doc) throw new DocumentIngestError('Document not found.', 404)
    authorize?.(doc.availability)
    return doc
  }
  return {
    DocumentIngestError,
    createAssistantDocumentFromBytes: async (input: {
      title?: string
      fileName: string
      mimeType: string
      bytes: Uint8Array
      createdById: string
      availability: Sides
      replaceId?: string
      authorize?: (current: Sides) => void
    }) => {
      if (input.bytes.byteLength > 50 * 1024 * 1024) {
        throw new DocumentIngestError('The file is too large. The limit is 50 MB.', 413)
      }
      if (input.replaceId) {
        const doc = locked(input.replaceId, input.authorize)
        state.writes.push({ op: 'replace', id: doc.id, input })
        // As the real replace: file fields only; a title given here is never
        // written. A ready document keeps its file until the new one is read.
        if (doc.status === 'ready') {
          doc.replacementFileName = input.fileName
          return { id: doc.id, title: doc.title, status: 'ready', fileVersion: 2 }
        }
        doc.status = 'processing'
        doc.fileName = input.fileName
        return { id: doc.id, title: doc.title, status: 'processing', fileVersion: 2 }
      }
      const doc: Doc = {
        id: createId('assistant_document'),
        title: input.title ?? input.fileName.replace(/\.\w+$/, ''),
        fileName: input.fileName,
        mimeType: input.mimeType,
        status: 'processing',
        failureReason: null,
        byteSize: input.bytes.byteLength,
        pageCount: null,
        availability: input.availability,
        replacementFileName: null,
        replacementFailure: null,
        createdAt: new Date('2026-12-01T00:00:00Z'),
        updatedAt: new Date('2026-12-01T00:00:00Z'),
        uploadedBy: { id: input.createdById, name: 'CI' },
      }
      state.writes.push({ op: 'create', id: doc.id, input })
      state.docs.unshift(doc)
      return { id: doc.id, title: doc.title, status: 'processing', fileVersion: 1 }
    },
    deleteAssistantDocument: async (id: string, authorize?: (current: Sides) => void) => {
      const doc = state.docs.find((d) => d.id === id)
      if (!doc) return
      authorize?.(doc.availability)
      state.writes.push({ op: 'delete', id })
      state.docs = state.docs.filter((d) => d.id !== id)
    },
  }
})

import { Route as CollectionRoute } from '../documents/index'
import { Route as ItemRoute } from '../documents/$documentId'
import { Route as FileRoute } from '../documents/$documentId.file'

type Handler = (ctx: { request: Request; params?: Record<string, string> }) => Promise<Response>
const handlersOf = (route: { options: { server?: unknown } }) =>
  (route.options.server as { handlers: Record<string, Handler> }).handlers
const collection = handlersOf(CollectionRoute)
const item = handlersOf(ItemRoute)
const file = handlersOf(FileRoute)

const BASE = 'http://localhost/api/v1/ai/documents'
const PDF_BYTES = new Uint8Array(Buffer.from('%PDF-1.7\nhello\n%%EOF', 'latin1'))
const BOTH = ['ai.customer.manage', 'ai.teammate.manage']
const TEAMMATE = ['ai.teammate.manage']

/** An upload: the file as the body, the rest in the query. */
function upload(
  params: Record<string, string> = {},
  options: {
    bytes?: Uint8Array<ArrayBuffer>
    type?: string | null
    fileName?: string | null
    url?: string
    method?: string
  } = {}
): Request {
  const url = new URL(options.url ?? BASE)
  const fileName = options.fileName === undefined ? 'refund-policy.pdf' : options.fileName
  if (fileName !== null) url.searchParams.set('fileName', fileName)
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value)
  const type = options.type === undefined ? 'application/pdf' : options.type
  return new Request(url, {
    method: options.method ?? 'POST',
    headers: type ? { 'content-type': type } : {},
    body: options.bytes ?? PDF_BYTES,
  })
}

const json = (method: string, body: unknown) =>
  new Request(BASE, {
    method,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })

function seed(availability: Sides, overrides: Partial<Doc> = {}): Doc {
  const doc: Doc = {
    id: createId('assistant_document'),
    title: 'Handbook',
    fileName: 'handbook.pdf',
    mimeType: 'application/pdf',
    status: 'ready',
    failureReason: null,
    byteSize: 1200,
    pageCount: 3,
    availability,
    replacementFileName: null,
    replacementFailure: null,
    createdAt: new Date('2026-11-01T00:00:00Z'),
    updatedAt: new Date('2026-11-01T00:00:00Z'),
    uploadedBy: null,
    ...overrides,
  }
  state.docs.push(doc)
  return doc
}

beforeEach(() => {
  state.scopes = null
  state.permissions = BOTH
  state.docs = []
  state.writes = []
  state.staleRead = {}
})

describe('the check under the row lock', () => {
  // The early read saw a Copilot-only document; by the time the row is
  // locked it is on the Agent too, so a teammate-only key is refused there.
  function agentAddedMeanwhile(): Doc {
    state.permissions = TEAMMATE
    const doc = seed({ agent: true, copilot: true })
    state.staleRead[doc.id] = { agent: false, copilot: true }
    return doc
  }

  it('refuses a rename', async () => {
    const doc = agentAddedMeanwhile()
    const res = await item.PATCH({
      request: json('PATCH', { title: 'Changed' }),
      params: { documentId: doc.id },
    })
    expect(res.status).toBe(403)
    expect(state.writes).toEqual([])
  })

  it('refuses an availability change', async () => {
    const doc = agentAddedMeanwhile()
    const res = await item.PATCH({
      request: json('PATCH', { availability: { agent: false, copilot: false } }),
      params: { documentId: doc.id },
    })
    expect(res.status).toBe(403)
    expect(state.writes).toEqual([])
  })

  it('refuses a replace', async () => {
    const doc = agentAddedMeanwhile()
    const res = await file.PUT({
      request: upload({}, { method: 'PUT' }),
      params: { documentId: doc.id },
    })
    expect(res.status).toBe(403)
    expect(state.writes).toEqual([])
  })

  it('refuses a delete', async () => {
    const doc = agentAddedMeanwhile()
    const res = await item.DELETE({
      request: new Request(BASE, { method: 'DELETE' }),
      params: { documentId: doc.id },
    })
    expect(res.status).toBe(403)
    expect(state.docs).toHaveLength(1)
  })
})

describe('GET /ai/documents', () => {
  it('lists documents with status, failure reason and availability', async () => {
    const failed = seed(
      { agent: true, copilot: false },
      { status: 'failed', failureReason: 'password_protected' }
    )
    const res = await collection.GET({ request: new Request(BASE) })
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.data).toEqual([
      {
        id: failed.id,
        title: 'Handbook',
        fileName: 'handbook.pdf',
        mimeType: 'application/pdf',
        status: 'failed',
        failureReason: 'password_protected',
        failureMessage: 'Password-protected PDF',
        byteSize: 1200,
        pageCount: 3,
        availability: { agent: true, copilot: false },
        replacementFileName: null,
        replacementFailure: null,
        uploadedBy: null,
        createdAt: '2026-11-01T00:00:00.000Z',
        updatedAt: '2026-11-01T00:00:00.000Z',
      },
    ])
    expect(body.meta.pagination).toEqual({ cursor: null, hasMore: false, total: 1 })
  })

  it('shows a working document whose replacement file failed as ready, with why', async () => {
    seed({ agent: true, copilot: true }, { replacementFailure: 'no_text' })
    seed({ agent: true, copilot: true }, { replacementFileName: 'handbook-2027.pdf' })
    const body = await (await collection.GET({ request: new Request(BASE) })).json()
    expect(
      body.data.map((d: Record<string, unknown>) => ({
        status: d.status,
        failureReason: d.failureReason,
        replacementFileName: d.replacementFileName,
        replacementFailure: d.replacementFailure,
      }))
    ).toEqual(
      expect.arrayContaining([
        {
          status: 'ready',
          failureReason: null,
          replacementFileName: null,
          replacementFailure: { reason: 'no_text', message: 'No text to read' },
        },
        {
          status: 'ready',
          failureReason: null,
          replacementFileName: 'handbook-2027.pdf',
          replacementFailure: null,
        },
      ])
    )
  })

  it('lets a read-only teammate-AI key read; refuses without read:feedback or an AI permission', async () => {
    state.scopes = ['read:feedback']
    state.permissions = TEAMMATE
    expect((await collection.GET({ request: new Request(BASE) })).status).toBe(200)
    state.scopes = ['read:settings']
    expect((await collection.GET({ request: new Request(BASE) })).status).toBe(403)
    state.scopes = null
    state.permissions = ['settings.manage']
    expect((await collection.GET({ request: new Request(BASE) })).status).toBe(403)
  })

  it('answers 400 for a malformed cursor, one of another type, and one that names no document', async () => {
    seed({ agent: true, copilot: true })
    for (const cursor of ['nope', createId('assistant_snippet'), createId('assistant_document')]) {
      const res = await collection.GET({ request: new Request(`${BASE}?cursor=${cursor}`) })
      expect(res.status).toBe(400)
    }
  })
})

describe('POST /ai/documents', () => {
  it('uploads a PDF as the key, on the assistants asked for, queued as processing', async () => {
    const res = await collection.POST({
      request: upload({ title: 'Refunds', agent: 'false', copilot: 'true' }),
    })
    expect(res.status).toBe(201)
    const body = await res.json()
    expect(body.data).toMatchObject({
      title: 'Refunds',
      fileName: 'refund-policy.pdf',
      status: 'processing',
      availability: { agent: false, copilot: true },
    })
    expect(state.writes[0].input).toMatchObject({
      mimeType: 'application/pdf',
      createdById: 'principal_key',
      availability: { agent: false, copilot: true },
    })
    expect((state.writes[0].input?.bytes as Uint8Array).byteLength).toBe(PDF_BYTES.byteLength)
  })

  it('reads an unnamed type by its first bytes, and defaults to every assistant the key manages', async () => {
    const res = await collection.POST({ request: upload({}, { type: 'application/octet-stream' }) })
    expect(res.status).toBe(201)
    expect((await res.json()).data.availability).toEqual({ agent: true, copilot: true })
    expect(state.writes[0].input?.mimeType).toBe('application/pdf')
  })

  it('refuses a teammate-only key that puts a document on the Agent, storing nothing', async () => {
    state.permissions = TEAMMATE
    const res = await collection.POST({ request: upload({ agent: 'true', copilot: 'true' }) })
    expect(res.status).toBe(403)
    expect((await res.json()).error.message).toContain('ai.customer.manage')
    expect(state.writes).toEqual([])
  })

  it('gives a teammate-only key a Copilot-only document by default', async () => {
    state.permissions = TEAMMATE
    const res = await collection.POST({ request: upload() })
    expect(res.status).toBe(201)
    expect((await res.json()).data.availability).toEqual({ agent: false, copilot: true })
  })

  it('refuses a read-only key and a key with no AI permission', async () => {
    state.scopes = ['read:feedback']
    expect((await collection.POST({ request: upload() })).status).toBe(403)
    state.scopes = null
    state.permissions = ['post.create']
    expect((await collection.POST({ request: upload() })).status).toBe(403)
    expect(state.writes).toEqual([])
  })

  it('refuses a file that is not a PDF or Word document with 415', async () => {
    for (const request of [
      upload({}, { bytes: new Uint8Array([1, 2, 3, 4]), type: 'text/plain' }),
      upload({}, { bytes: new Uint8Array([1, 2, 3, 4]), type: 'application/octet-stream' }),
      // Named a PDF, but the bytes are a zip (a .docx).
      upload({}, { bytes: new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0, 0]) }),
    ]) {
      const res = await collection.POST({ request })
      expect(res.status).toBe(415)
      expect((await res.json()).error.code).toBe('UNSUPPORTED_MEDIA_TYPE')
    }
    expect(state.writes).toEqual([])
  })

  it('refuses a missing fileName and an empty body with 400', async () => {
    expect((await collection.POST({ request: upload({}, { fileName: null }) })).status).toBe(400)
    expect(
      (await collection.POST({ request: upload({}, { bytes: new Uint8Array(0) }) })).status
    ).toBe(400)
    expect(state.writes).toEqual([])
  })

  it('hands the service the very buffer it read, not a copy', async () => {
    const res = await collection.POST({ request: upload() })
    expect(res.status).toBe(201)
    const bytes = state.writes[0].input?.bytes as Uint8Array
    // One buffer the size of the file: read once, at its declared length.
    expect(bytes.buffer.byteLength).toBe(PDF_BYTES.byteLength)
  })

  it('refuses a body over 50 MB with 413, stopping the read', async () => {
    const chunk = new Uint8Array(1024 * 1024)
    let sent = 0
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        sent++
        if (sent > 60) controller.close()
        else controller.enqueue(chunk)
      },
    })
    const url = new URL(BASE)
    url.searchParams.set('fileName', 'big.pdf')
    const req = new Request(url, {
      method: 'POST',
      headers: { 'content-type': 'application/pdf' },
      body,
      duplex: 'half',
    } as RequestInit)
    const res = await collection.POST({ request: req })
    expect(res.status).toBe(413)
    expect((await res.json()).error.code).toBe('PAYLOAD_TOO_LARGE')
    expect(sent).toBeLessThan(60)
    expect(state.writes).toEqual([])
  })

  it('refuses half an availability with 400', async () => {
    expect((await collection.POST({ request: upload({ agent: 'true' }) })).status).toBe(400)
    expect(
      (await collection.POST({ request: upload({ agent: 'yes', copilot: 'true' }) })).status
    ).toBe(400)
    expect(state.writes).toEqual([])
  })
})

describe('GET /ai/documents/:id', () => {
  it('answers with one document, 404 for an unknown or malformed id', async () => {
    const doc = seed({ agent: true, copilot: true })
    const ok = await item.GET({ request: new Request(BASE), params: { documentId: doc.id } })
    expect((await ok.json()).data.id).toBe(doc.id)
    for (const documentId of [createId('assistant_document'), 'assistant_snippet_nope']) {
      expect((await item.GET({ request: new Request(BASE), params: { documentId } })).status).toBe(
        404
      )
    }
  })
})

describe('PATCH /ai/documents/:id', () => {
  it('renames and sets availability', async () => {
    const doc = seed({ agent: false, copilot: true })
    const res = await item.PATCH({
      request: json('PATCH', {
        title: 'Staff handbook',
        availability: { agent: true, copilot: true },
      }),
      params: { documentId: doc.id },
    })
    expect(res.status).toBe(200)
    expect((await res.json()).data).toMatchObject({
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
  })

  it('refuses a teammate-only key renaming a document the Agent uses, writing nothing', async () => {
    state.permissions = TEAMMATE
    const doc = seed({ agent: true, copilot: true })
    const res = await item.PATCH({
      request: json('PATCH', { title: 'Changed' }),
      params: { documentId: doc.id },
    })
    expect(res.status).toBe(403)
    expect(state.writes).toEqual([])
  })

  it('refuses a teammate-only key that turns the Agent on, writing nothing', async () => {
    state.permissions = TEAMMATE
    const doc = seed({ agent: false, copilot: true })
    const res = await item.PATCH({
      request: json('PATCH', { title: 'Changed', availability: { agent: true, copilot: true } }),
      params: { documentId: doc.id },
    })
    expect(res.status).toBe(403)
    expect(state.writes).toEqual([])
    expect(doc.title).toBe('Handbook')
  })

  it('lets a teammate-only key take a Copilot-only document off Copilot', async () => {
    state.permissions = TEAMMATE
    const doc = seed({ agent: false, copilot: true })
    const res = await item.PATCH({
      request: json('PATCH', { availability: { agent: false, copilot: false } }),
      params: { documentId: doc.id },
    })
    expect(res.status).toBe(200)
    expect(doc.availability).toEqual({ agent: false, copilot: false })
  })

  it('answers 400 for an empty body and 404 for an unknown document', async () => {
    const doc = seed({ agent: true, copilot: true })
    expect(
      (await item.PATCH({ request: json('PATCH', {}), params: { documentId: doc.id } })).status
    ).toBe(400)
    expect(
      (
        await item.PATCH({
          request: json('PATCH', { title: 'x' }),
          params: { documentId: createId('assistant_document') },
        })
      ).status
    ).toBe(404)
  })
})

describe('PUT /ai/documents/:id/file', () => {
  it('replaces the file, keeping the document, its current file while the new one reads, and its availability', async () => {
    const doc = seed({ agent: true, copilot: false })
    const res = await file.PUT({
      request: upload({}, { method: 'PUT', fileName: 'handbook-v2.pdf' }),
      params: { documentId: doc.id },
    })
    expect(res.status).toBe(200)
    expect((await res.json()).data).toMatchObject({
      id: doc.id,
      status: 'ready',
      fileName: 'handbook.pdf',
      replacementFileName: 'handbook-v2.pdf',
      replacementFailure: null,
      availability: { agent: true, copilot: false },
    })
    expect(state.writes[0]).toMatchObject({
      op: 'replace',
      input: { replaceId: doc.id, availability: { agent: true, copilot: false } },
    })
    // Replace is the file only: no title reaches the service.
    expect(state.writes[0].input?.title).toBeUndefined()
    expect(doc.title).toBe('Handbook')
  })

  it('refuses a title, agent or copilot on replace with 400, writing nothing', async () => {
    const doc = seed({ agent: true, copilot: false })
    const extras: Record<string, string>[] = [{ title: 'New' }, { agent: 'false', copilot: 'true' }]
    for (const params of extras) {
      const res = await file.PUT({
        request: upload(params, { method: 'PUT' }),
        params: { documentId: doc.id },
      })
      expect(res.status).toBe(400)
      expect((await res.json()).error.message).toContain('PATCH')
    }
    expect(state.writes).toEqual([])
    expect(doc.title).toBe('Handbook')
  })

  it('refuses a teammate-only key replacing a document the Agent uses, before reading the file', async () => {
    state.permissions = TEAMMATE
    const doc = seed({ agent: true, copilot: true })
    const res = await file.PUT({
      request: upload({}, { method: 'PUT' }),
      params: { documentId: doc.id },
    })
    expect(res.status).toBe(403)
    expect(state.writes).toEqual([])
  })

  it('answers 404 for an unknown document', async () => {
    const res = await file.PUT({
      request: upload({}, { method: 'PUT' }),
      params: { documentId: createId('assistant_document') },
    })
    expect(res.status).toBe(404)
  })
})

describe('DELETE /ai/documents/:id', () => {
  it('deletes with 204', async () => {
    const doc = seed({ agent: true, copilot: true })
    const res = await item.DELETE({
      request: new Request(BASE, { method: 'DELETE' }),
      params: { documentId: doc.id },
    })
    expect(res.status).toBe(204)
    expect(state.docs).toEqual([])
  })

  it('refuses a teammate-only key on a document the Agent uses, deleting nothing', async () => {
    state.permissions = TEAMMATE
    const doc = seed({ agent: true, copilot: false })
    const res = await item.DELETE({
      request: new Request(BASE, { method: 'DELETE' }),
      params: { documentId: doc.id },
    })
    expect(res.status).toBe(403)
    expect(state.docs).toHaveLength(1)
  })

  it('refuses a read-only key, and answers 404 for an unknown document', async () => {
    const doc = seed({ agent: false, copilot: true })
    state.scopes = ['read:feedback']
    expect(
      (
        await item.DELETE({
          request: new Request(BASE, { method: 'DELETE' }),
          params: { documentId: doc.id },
        })
      ).status
    ).toBe(403)
    state.scopes = null
    expect(
      (
        await item.DELETE({
          request: new Request(BASE, { method: 'DELETE' }),
          params: { documentId: createId('assistant_document') },
        })
      ).status
    ).toBe(404)
    expect(state.docs).toHaveLength(1)
  })
})
