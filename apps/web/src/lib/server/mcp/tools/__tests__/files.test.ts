import { describe, it, expect, beforeEach, vi } from 'vitest'
import type { CallToolResult } from '@modelcontextprotocol/server'

const mockStoreFile = vi.fn()
const mockToUploadedFile = vi.fn()

vi.mock('@/lib/server/domains/files/files.service', () => ({
  storeFile: (...a: unknown[]) => mockStoreFile(...a),
  toUploadedFile: (...a: unknown[]) => mockToUploadedFile(...a),
}))

import { registerFileTools, MCP_UPLOAD_MAX_BYTES } from '../files'
import type { McpAuthContext } from '../../types'

type Handler = (args: Record<string, unknown>) => Promise<CallToolResult>

function collect(auth: McpAuthContext): Map<string, Handler> {
  const handlers = new Map<string, Handler>()
  const fakeServer = {
    registerTool: (name: string, _c: unknown, handler: Handler) => {
      handlers.set(name, handler)
    },
  }
  registerFileTools(fakeServer as never, auth)
  return handlers
}

function collectDescriptions(auth: McpAuthContext): Map<string, string> {
  const descriptions = new Map<string, string>()
  const fakeServer = {
    registerTool: (name: string, config: { description: string }) => {
      descriptions.set(name, config.description)
    },
  }
  registerFileTools(fakeServer as never, auth)
  return descriptions
}

const teamAuth = {
  principalId: 'principal_key',
  userId: 'user_1',
  name: 'Agent',
  email: 'agent@acme.com',
  role: 'admin' as const,
  authMethod: 'api-key' as const,
  scopes: ['read:chat', 'write:chat'],
} as unknown as McpAuthContext

const parse = (r: CallToolResult) => JSON.parse((r.content[0] as { text: string }).text)

beforeEach(() => vi.clearAllMocks())

describe('file MCP tools', () => {
  it('registers upload_file', () => {
    expect([...collect(teamAuth).keys()]).toEqual(['upload_file'])
  })

  it('stores the decoded bytes as an api-sourced, verified-sender file and returns fileId + name', async () => {
    const bytes = new TextEncoder().encode('%PDF-1.4 fake pdf bytes')
    mockStoreFile.mockResolvedValue({ id: 'file_1', name: 'invoice.pdf' })
    mockToUploadedFile.mockReturnValue({
      fileId: 'file_1',
      url: '/api/storage/files/1?read=sig',
      name: 'invoice.pdf',
      contentType: 'application/pdf',
      size: bytes.byteLength,
      family: 'pdf',
    })

    const out = await collect(teamAuth).get('upload_file')!({
      name: 'invoice.pdf',
      contentBase64: Buffer.from(bytes).toString('base64'),
    })

    expect(mockStoreFile).toHaveBeenCalledWith({
      bytes: expect.anything(),
      name: 'invoice.pdf',
      source: 'api',
      uploadedById: 'principal_key',
      unverifiedSender: false,
    })
    const [[storeArgs]] = mockStoreFile.mock.calls
    expect(Buffer.from(storeArgs.bytes).toString()).toBe('%PDF-1.4 fake pdf bytes')
    expect(parse(out)).toEqual({ fileId: 'file_1', name: 'invoice.pdf' })
  })

  it('takes an upload from a teammate who holds only the feedback write scope', async () => {
    mockStoreFile.mockResolvedValue({ id: 'file_2', name: 'trace.txt' })
    const feedbackOnly = { ...teamAuth, scopes: ['read:feedback', 'write:feedback'] }
    const out = await collect(feedbackOnly as McpAuthContext).get('upload_file')!({
      name: 'trace.txt',
      contentBase64: Buffer.from('x').toString('base64'),
    })
    expect(out.isError).not.toBe(true)
    expect(parse(out)).toEqual({ fileId: 'file_2', name: 'trace.txt' })
  })

  it('refuses a caller with neither write scope, a portal user, and a teammate who can write nothing a file attaches to', async () => {
    const upload = { name: 'a.txt', contentBase64: Buffer.from('x').toString('base64') }
    const readOnly = { ...teamAuth, scopes: ['read:feedback', 'read:chat'] } as McpAuthContext
    const refusedScope = await collect(readOnly).get('upload_file')!(upload)
    expect(refusedScope.isError).toBe(true)
    expect((refusedScope.content[0] as { text: string }).text).toContain('write:feedback')

    const portal = { ...teamAuth, role: 'user', scopes: ['write:feedback'] } as McpAuthContext
    expect((await collect(portal).get('upload_file')!(upload)).isError).toBe(true)

    // post.create rides write:feedback: holding it with only write:chat uploads nothing.
    const mismatched = {
      ...teamAuth,
      scopes: ['write:chat'],
      permissions: new Set(['post.create']),
    } as unknown as McpAuthContext
    expect((await collect(mismatched).get('upload_file')!(upload)).isError).toBe(true)
    const matched = {
      ...teamAuth,
      scopes: ['write:feedback'],
      permissions: new Set(['post.create']),
    } as unknown as McpAuthContext
    mockStoreFile.mockResolvedValue({ id: 'file_3', name: 'a.txt' })
    expect((await collect(matched).get('upload_file')!(upload)).isError).not.toBe(true)
    expect(mockStoreFile).toHaveBeenCalledTimes(1)
  })

  it('says a file can be attached to posts and comments', () => {
    const description = collectDescriptions(teamAuth).get('upload_file')!
    expect(description).toContain('create_post')
    expect(description).toContain('add_comment')
    expect(description).toContain('update_comment')
  })

  it('never uses an em dash in the upload_file description (public MCP docs)', () => {
    const description = collectDescriptions(teamAuth).get('upload_file')!
    expect(description).not.toContain('—')
  })

  it('rejects more than the upload limit decoded, with a clear message, before calling storeFile', async () => {
    const big = new Uint8Array(MCP_UPLOAD_MAX_BYTES + 1)
    const out = await collect(teamAuth).get('upload_file')!({
      name: 'big.bin',
      contentBase64: Buffer.from(big).toString('base64'),
    })

    expect(mockStoreFile).not.toHaveBeenCalled()
    expect(out.isError).toBe(true)
    const text = (out.content[0] as { text: string }).text.toLowerCase()
    expect(text).toContain('too large')
    expect(text).toContain('mb')
    expect(text).toContain('/api/v1/files')
  })
})
