/**
 * How many array elements and object keys the MCP server reads from a caller.
 *
 * Two ceilings, both far above the largest input any tool accepts: one on the
 * arguments of a single tool call, applied by the SDK before a tool schema
 * runs, and one on the whole request body, applied by the handler before
 * anything else reads it.
 *
 * Driven through the real request entry point (handleMcpRequest) in both
 * protocol eras, and through the in-memory session the assistant uses, with
 * only auth and settings mocked.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { ApiKey } from '@/lib/server/domains/api-keys'
import type { ApiKeyId, PrincipalId } from '@quackback/ids'

const hoisted = vi.hoisted(() => ({
  devConfig: vi.fn(),
  withApiKeyAuth: vi.fn(),
}))

vi.mock('@/lib/server/domains/settings/settings.service', () => ({
  getDeveloperConfig: hoisted.devConfig,
  getWorkspaceSettings: vi.fn().mockResolvedValue(null),
  isFeatureEnabled: vi.fn().mockResolvedValue(true),
}))
vi.mock('@/lib/server/domains/api/auth', () => ({ withApiKeyAuth: hoisted.withApiKeyAuth }))
vi.mock('@/lib/server/policy/permissions', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/server/policy/permissions')>()
  return {
    ...actual,
    permissionsForPrincipal: async (_id: unknown, role: 'admin' | 'member' | 'user') =>
      actual.permissionsForLegacyRole(role),
  }
})
vi.mock('@/lib/server/config', () => ({
  config: { baseUrl: 'https://example.com', trustedProxyHops: 1 },
  getBaseUrl: () => 'https://example.com',
}))
vi.mock('@/lib/server/audit/log', () => ({ recordAuditEvent: vi.fn(async () => undefined) }))

import { handleMcpRequest } from '../handler'
import {
  MCP_MAX_REQUEST_ELEMENTS,
  MCP_MAX_TOOL_INPUT_ELEMENTS,
  exceedsElementLimit,
} from '../input-limits'
import { openWorkspaceMcp } from '@/lib/server/domains/assistant/mcp-workspace-tools'
import { API_KEY_SCOPES } from '@/lib/shared/api-key-scopes'
import { MAX_HOLIDAYS, MAX_INTERVALS } from '@/lib/shared/office-hours'
import { MAX_GLOSSARY_TERMS } from '@/lib/shared/language-settings-view'
import { SUPPORTED_LOCALES } from '@/lib/shared/i18n'
import type { McpAuthContext } from '../types'

const MODERN = '2026-07-28'
const LEGACY = '2025-11-25'
const URL = 'https://example.com/api/mcp'
const OVER_LIMIT = new RegExp(
  `Invalid arguments for tool \\w+: arguments contain more than the maximum of ${MCP_MAX_TOOL_INPUT_ELEMENTS} elements`
)

type ToolResult = { isError?: boolean; content: { type: string; text: string }[] }
type Era = 'modern' | 'legacy'

const ENVELOPE = {
  'io.modelcontextprotocol/protocolVersion': MODERN,
  'io.modelcontextprotocol/clientInfo': { name: 'conformance', version: '1.0.0' },
  'io.modelcontextprotocol/clientCapabilities': {},
}

function post(body: unknown, headers: Record<string, string>): Request {
  return new Request(URL, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      authorization: 'Bearer qb_testkey',
      ...headers,
    },
    body: JSON.stringify(body),
  })
}

function toolCall(
  era: Era,
  name: string,
  args: Record<string, unknown>,
  envelope: Record<string, unknown> = ENVELOPE
): Request {
  const modern = era === 'modern'
  return post(
    {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name, arguments: args, ...(modern ? { _meta: envelope } : {}) },
    },
    modern
      ? { 'mcp-protocol-version': MODERN, 'mcp-method': 'tools/call', 'mcp-name': name }
      : { 'mcp-protocol-version': LEGACY }
  )
}

async function callTool(era: Era, name: string, args: Record<string, unknown>) {
  const response = await handleMcpRequest(toolCall(era, name, args))
  expect(response.status).toBe(200)
  const body = (await response.json()) as { result: ToolResult }
  return body.result
}

/** The refusal of a request with too many elements: a 413 that names both limits. */
async function expectTooManyElements(response: Response) {
  expect(response.status).toBe(413)
  const body = (await response.json()) as { error: { code: number; message: string } }
  expect(body.error.message).toBe(
    'Request has too many items: at most 20,000 array elements and object keys in one request, and 10,000 in the arguments of one tool call. Send them over several requests.'
  )
}

/** An object with `count` keys. */
function keys(count: number): Record<string, number> {
  return Object.fromEntries(Array.from({ length: count }, (_, i) => [`k${i}`, 0]))
}

/** `tagIds` is one key, so a list of `total - 1` ids makes `total` elements. */
function tagIdsTotalling(total: number): { tagIds: string[] } {
  return { tagIds: Array.from({ length: total - 1 }, (_, i) => `tag_${i}`) }
}

beforeEach(() => {
  vi.clearAllMocks()
  hoisted.devConfig.mockResolvedValue({ mcpEnabled: true, mcpPortalAccessEnabled: true })
  hoisted.withApiKeyAuth.mockResolvedValue({
    apiKey: { id: 'apikey_1' as ApiKeyId, name: 'CI key', scopes: null } as unknown as ApiKey,
    principalId: 'principal_1' as PrincipalId,
    role: 'admin',
    principal: { type: 'service', displayName: 'CI key' },
    importMode: false,
  })
})

describe.each(['modern', 'legacy'] as const)('one tool call on %s requests', (era) => {
  it('refuses a call with more elements than the limit, and says what the limit is', async () => {
    // No title: were the schema to run, the answer would name the title.
    const result = await callTool(
      era,
      'create_post',
      tagIdsTotalling(MCP_MAX_TOOL_INPUT_ELEMENTS + 1)
    )

    expect(result.isError).toBe(true)
    expect(result.content).toHaveLength(1)
    expect(result.content[0].text).toMatch(OVER_LIMIT)
  })

  it('lets a call at the limit through to the tool schema', async () => {
    const result = await callTool(era, 'create_post', tagIdsTotalling(MCP_MAX_TOOL_INPUT_ELEMENTS))

    // The schema ran: it asks for the missing title, and has no complaint about size.
    expect(result.isError).toBe(true)
    expect(result.content[0].text).toMatch(/Input validation error.*title/)
    expect(result.content[0].text).not.toMatch(/maximum of/)
  })

  it('has room for the largest settings change a tool accepts', async () => {
    const result = await callTool(era, 'update_settings', {
      area: 'office_hours',
      patch: {
        enabled: true,
        timezone: 'Europe/London',
        intervals: Array.from({ length: MAX_INTERVALS }, (_, i) => ({
          day: i % 7,
          start: '09:00',
          end: '17:00',
        })),
        holidays: Array.from({ length: MAX_HOLIDAYS }, (_, i) => ({
          date: `2027-01-${String((i % 28) + 1).padStart(2, '0')}`,
          name: `Holiday ${i}`,
          recurringAnnual: false,
        })),
      },
      dry_run: true,
    })

    expect(result.content[0].text).not.toMatch(/maximum of|Input validation error/)
  })

  it('has room for a languages change that replaces the whole glossary', async () => {
    const [defaultLanguage, ...extraLanguages] = SUPPORTED_LOCALES
    const result = await callTool(era, 'update_settings', {
      area: 'languages',
      patch: {
        defaultLanguage,
        extraLanguages,
        pageLabels: extraLanguages.map((language) => ({
          language,
          homepageTitle: 'Help',
          homepageDescription: 'Answers',
          searchPlaceholder: 'Search',
        })),
        translateArticles: true,
        translateChangelog: true,
        translatePosts: true,
        translateConversations: true,
        glossary: Array.from({ length: MAX_GLOSSARY_TERMS }, (_, i) => ({
          term: `Term ${i}`,
          translations: Object.fromEntries(SUPPORTED_LOCALES.map((l) => [l, `Term ${i} ${l}`])),
        })),
      },
      dry_run: true,
    })

    expect(result.content[0].text).not.toMatch(/maximum of|Input validation error/)
  })
})

describe('one tool call on the assistant workspace session', () => {
  const auth: McpAuthContext = {
    principalId: 'principal_1' as PrincipalId,
    name: 'Test',
    role: 'admin',
    authMethod: 'oauth',
    scopes: [...API_KEY_SCOPES],
  }

  it('refuses a call over the limit with the same message', async () => {
    const opened = await openWorkspaceMcp(auth)
    try {
      const result = await opened.session.callTool(
        'create_post',
        tagIdsTotalling(MCP_MAX_TOOL_INPUT_ELEMENTS + 1)
      )
      expect(result.ok).toBe(false)
      expect(result.note).toMatch(OVER_LIMIT)
    } finally {
      await opened.close()
    }
  })
})

describe('one whole request', () => {
  it('refuses a tool call far over the limit before any of it is validated', async () => {
    for (const era of ['modern', 'legacy'] as const) {
      const request = toolCall(era, 'search', {
        tagIds: Array.from({ length: MCP_MAX_REQUEST_ELEMENTS }, () => 0),
      })
      await expectTooManyElements(await handleMcpRequest(request))
    }
  })

  it('refuses an initialize whose capabilities hold too many entries', async () => {
    const request = post(
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: LEGACY,
          clientInfo: { name: 'conformance', version: '1.0.0' },
          capabilities: { experimental: keys(MCP_MAX_REQUEST_ELEMENTS) },
        },
      },
      { 'mcp-protocol-version': LEGACY }
    )

    await expectTooManyElements(await handleMcpRequest(request))
  })

  it('refuses a 2026 request whose envelope holds too many entries', async () => {
    const request = toolCall(
      'modern',
      'widget_install_status',
      {},
      {
        ...ENVELOPE,
        'io.modelcontextprotocol/clientCapabilities': {
          experimental: keys(MCP_MAX_REQUEST_ELEMENTS),
        },
      }
    )

    await expectTooManyElements(await handleMcpRequest(request))
  })

  it('refuses a batch that is over the limit in total, though each call is under its own', async () => {
    const call = (id: number) => ({
      jsonrpc: '2.0',
      id,
      method: 'tools/call',
      params: { name: 'create_post', arguments: tagIdsTotalling(MCP_MAX_TOOL_INPUT_ELEMENTS) },
    })
    const request = post([call(1), call(2), call(3)], { 'mcp-protocol-version': LEGACY })

    await expectTooManyElements(await handleMcpRequest(request))
  })

  it('refuses before the caller is authenticated', async () => {
    const request = toolCall('legacy', 'search', keys(MCP_MAX_REQUEST_ELEMENTS))
    await expectTooManyElements(await handleMcpRequest(request))
    expect(hoisted.withApiKeyAuth).not.toHaveBeenCalled()
  })

  it('answers a batch of ordinary calls', async () => {
    const call = (id: number) => ({
      jsonrpc: '2.0',
      id,
      method: 'tools/call',
      params: { name: 'create_post', arguments: tagIdsTotalling(100) },
    })
    const response = await handleMcpRequest(
      post([call(1), call(2), call(3)], { 'mcp-protocol-version': LEGACY })
    )

    expect(response.status).toBe(200)
    expect(await response.json()).toHaveLength(3)
  })
})

describe('exceedsElementLimit', () => {
  it('counts array elements and object keys together, at every depth', () => {
    // a, b, the two elements of b, c, d: six.
    const value = { a: 1, b: [1, { c: { d: null } }] }
    expect(exceedsElementLimit(value, 6)).toBe(false)
    expect(exceedsElementLimit(value, 5)).toBe(true)
  })

  it('counts a string, a number or nothing at all as no elements', () => {
    expect(exceedsElementLimit('x'.repeat(10_000), 1)).toBe(false)
    expect(exceedsElementLimit(42, 1)).toBe(false)
    expect(exceedsElementLimit(undefined, 1)).toBe(false)
    expect(exceedsElementLimit(null, 1)).toBe(false)
  })

  it('counts each message of a batch', () => {
    expect(exceedsElementLimit([{ id: 1 }, { id: 2 }], 4)).toBe(false)
    expect(exceedsElementLimit([{ id: 1 }, { id: 2 }], 3)).toBe(true)
  })
})
