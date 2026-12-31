/**
 * Snippet server fns: permission gate + boundary validation. createServerFn
 * is stubbed to a directly-callable fn (mirrors assistant-guidance.test.ts)
 * so the real zod validator runs on each call.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { PERMISSIONS, type PermissionKey } from '@/lib/shared/permissions'

vi.mock('@tanstack/react-start', () => ({
  createServerFn: () => {
    let _schema: { parse: (v: unknown) => unknown } | null = null
    let _handler: ((args: { data: unknown }) => Promise<unknown>) | null = null
    const fn = async (args?: { data: unknown }) => {
      if (!_handler) throw new Error('handler not registered')
      return _handler({ data: _schema ? _schema.parse(args?.data) : args?.data })
    }
    fn.validator = (schema: { parse: (v: unknown) => unknown }) => {
      _schema = schema
      return fn
    }
    fn.handler = (h: (args: { data: unknown }) => Promise<unknown>) => {
      _handler = h
      return fn
    }
    return fn
  },
}))

const hoisted = vi.hoisted(() => ({
  requireAuth: vi.fn(),
  createSnippet: vi.fn(),
  listSnippets: vi.fn(),
  updateSnippet: vi.fn(),
  deleteSnippet: vi.fn(),
}))

vi.mock('@/lib/server/functions/auth-helpers', async () =>
  (await import('./ai-auth-mock')).aiAuthHelpers(hoisted.requireAuth)
)
vi.mock('@/lib/server/domains/assistant/snippet.service', () => ({
  createSnippet: hoisted.createSnippet,
  listSnippets: hoisted.listSnippets,
  updateSnippet: hoisted.updateSnippet,
  deleteSnippet: hoisted.deleteSnippet,
}))

import {
  listSnippetsFn,
  createSnippetFn,
  updateSnippetFn,
  deleteSnippetFn,
} from '../assistant-snippets'
import { dashboardAuth } from './ai-auth-mock'

type Sides = { agent: boolean; copilot: boolean }
const AGENT: Sides = { agent: true, copilot: false }
const COPILOT: Sides = { agent: false, copilot: true }
const BOTH: Sides = { agent: true, copilot: true }
const NEITHER: Sides = { agent: false, copilot: false }
const CUSTOMER = PERMISSIONS.AI_CUSTOMER_MANAGE
const TEAMMATE = PERMISSIONS.AI_TEAMMATE_MANAGE

/** Current availability per stored snippet, handed to the authorizer as the real service does. */
const stored: Record<string, Sides> = {
  assistant_snippet_1: COPILOT,
  assistant_snippet_agent: AGENT,
  assistant_snippet_both: BOTH,
  assistant_snippet_neither: NEITHER,
}
const writes: string[] = []

beforeEach(() => {
  vi.clearAllMocks()
  writes.length = 0
  hoisted.requireAuth.mockResolvedValue(dashboardAuth([CUSTOMER, TEAMMATE]))
  hoisted.listSnippets.mockResolvedValue([])
  hoisted.createSnippet.mockImplementation(async (input: { availability: Sides }) => {
    writes.push(`create ${JSON.stringify(input.availability)}`)
    return { id: 'assistant_snippet_new' }
  })
  hoisted.updateSnippet.mockImplementation(
    async (id: string, _patch: unknown, authorize?: (current: Sides) => void) => {
      authorize?.(stored[id])
      writes.push(`update ${id}`)
      return { id }
    }
  )
  hoisted.deleteSnippet.mockImplementation(
    async (id: string, authorize?: (current: Sides) => void) => {
      authorize?.(stored[id])
      writes.push(`delete ${id}`)
    }
  )
})

describe('permission gates', () => {
  it('listing opens to either AI permission and refuses everyone else', async () => {
    for (const held of [CUSTOMER, TEAMMATE]) {
      hoisted.requireAuth.mockResolvedValue(dashboardAuth([held]))
      await expect(listSnippetsFn()).resolves.toBeDefined()
    }
    hoisted.requireAuth.mockResolvedValue(dashboardAuth([PERMISSIONS.TAG_MANAGE]))
    await expect(listSnippetsFn()).rejects.toThrow('Access denied')
    await expect(
      updateSnippetFn({ data: { id: 'assistant_snippet_neither', enabled: false } })
    ).rejects.toThrow('Access denied')
    await expect(deleteSnippetFn({ data: { id: 'assistant_snippet_neither' } })).rejects.toThrow(
      'Access denied'
    )
    expect(writes).toEqual([])
  })

  it('only a customer AI manager can put a snippet in front of customers', async () => {
    const create = (availability: Sides) =>
      createSnippetFn({ data: { title: 'T', content: 'C', availability } })
    hoisted.requireAuth.mockResolvedValue(dashboardAuth([TEAMMATE]))
    await expect(create(AGENT)).rejects.toThrow('Access denied')
    await expect(create(BOTH)).rejects.toThrow('Access denied')
    await expect(
      updateSnippetFn({ data: { id: 'assistant_snippet_1', availability: BOTH } })
    ).rejects.toThrow('Access denied')
    expect(writes).toEqual([])
    await expect(create(COPILOT)).resolves.toBeDefined()
    await expect(create(NEITHER)).resolves.toBeDefined()
  })

  it('refuses a Copilot-only manager saving an Agent Q&A from the inbox Improve answer', async () => {
    hoisted.requireAuth.mockResolvedValue(dashboardAuth([TEAMMATE]))
    // New from the reply, Agent on.
    await expect(
      createSnippetFn({
        data: { title: 'How long do refunds take?', content: 'Ten days.', availability: AGENT },
      })
    ).rejects.toThrow('Access denied')
    // Update of the Agent Q&A the reply cited.
    await expect(
      updateSnippetFn({ data: { id: 'assistant_snippet_agent', content: 'Ten days.' } })
    ).rejects.toThrow('Access denied')
    expect(writes).toEqual([])
  })

  it('a one-permission manager cannot change or delete a snippet the other side uses', async () => {
    hoisted.requireAuth.mockResolvedValue(dashboardAuth([TEAMMATE]))
    for (const id of ['assistant_snippet_agent', 'assistant_snippet_both']) {
      await expect(updateSnippetFn({ data: { id, content: 'Changed' } })).rejects.toThrow(
        'Access denied'
      )
      await expect(updateSnippetFn({ data: { id, availability: COPILOT } })).rejects.toThrow(
        'Access denied'
      )
      await expect(deleteSnippetFn({ data: { id } })).rejects.toThrow('Access denied')
    }
    hoisted.requireAuth.mockResolvedValue(dashboardAuth([CUSTOMER]))
    for (const id of ['assistant_snippet_1', 'assistant_snippet_both']) {
      await expect(updateSnippetFn({ data: { id, enabled: false } })).rejects.toThrow(
        'Access denied'
      )
      await expect(deleteSnippetFn({ data: { id } })).rejects.toThrow('Access denied')
    }
    expect(writes).toEqual([])

    // Each keeps their own side.
    await expect(
      updateSnippetFn({ data: { id: 'assistant_snippet_agent', content: 'Changed' } })
    ).resolves.toBeDefined()
    hoisted.requireAuth.mockResolvedValue(dashboardAuth([TEAMMATE]))
    await expect(deleteSnippetFn({ data: { id: 'assistant_snippet_1' } })).resolves.toBeDefined()
  })

  it('a new snippet with no availability goes to every assistant the creator manages', async () => {
    const cases: Array<[PermissionKey[], Sides]> = [
      [[CUSTOMER, TEAMMATE], BOTH],
      [[CUSTOMER], AGENT],
      [[TEAMMATE], COPILOT],
    ]
    for (const [held, expected] of cases) {
      hoisted.requireAuth.mockResolvedValue(dashboardAuth(held))
      await createSnippetFn({ data: { title: 'T', content: 'C' } })
      expect(hoisted.createSnippet).toHaveBeenLastCalledWith(
        expect.objectContaining({ availability: expected })
      )
    }
  })

  it('propagates an auth rejection without touching the domain layer', async () => {
    hoisted.requireAuth.mockRejectedValue(new Error('Access denied'))
    await expect(listSnippetsFn()).rejects.toThrow('Access denied')
    expect(hoisted.listSnippets).not.toHaveBeenCalled()
  })
})

describe('listSnippetsFn', () => {
  it('returns every snippet (enabled or not)', async () => {
    hoisted.listSnippets.mockResolvedValue([{ id: 'assistant_snippet_1', enabled: false }])
    const result = await listSnippetsFn()
    expect(hoisted.listSnippets).toHaveBeenCalledWith()
    expect(result).toEqual([{ id: 'assistant_snippet_1', enabled: false }])
  })
})

describe('createSnippetFn', () => {
  it('rejects a title over 120 characters at the boundary', async () => {
    await expect(
      createSnippetFn({ data: { title: 'x'.repeat(121), content: 'Body.' } })
    ).rejects.toThrow()
    expect(hoisted.createSnippet).not.toHaveBeenCalled()
  })

  it('rejects content over 2000 characters at the boundary', async () => {
    await expect(
      createSnippetFn({ data: { title: 'Title', content: 'x'.repeat(2001) } })
    ).rejects.toThrow()
    expect(hoisted.createSnippet).not.toHaveBeenCalled()
  })

  it('rejects a malformed availability at the boundary', async () => {
    await expect(
      createSnippetFn({
        data: { title: 'Title', content: 'Body.', availability: { agent: 'yes' } } as never,
      })
    ).rejects.toThrow()
    expect(hoisted.createSnippet).not.toHaveBeenCalled()
  })

  it('passes a valid snippet through with the caller as creator', async () => {
    hoisted.createSnippet.mockResolvedValue({ id: 'assistant_snippet_1' })
    const result = await createSnippetFn({
      data: { title: 'Refund window', content: 'Refunds within 30 days.', availability: BOTH },
    })
    expect(result).toEqual({ id: 'assistant_snippet_1' })
    expect(hoisted.createSnippet).toHaveBeenCalledWith({
      title: 'Refund window',
      content: 'Refunds within 30 days.',
      availability: BOTH,
      enabled: undefined,
      createdById: 'principal_admin',
    })
  })
})

describe('updateSnippetFn', () => {
  it('rejects a malformed availability at the boundary', async () => {
    await expect(
      updateSnippetFn({ data: { id: 'assistant_snippet_1', availability: 'public' } as never })
    ).rejects.toThrow()
    expect(hoisted.updateSnippet).not.toHaveBeenCalled()
  })

  it('passes a partial patch through to the domain layer', async () => {
    const result = await updateSnippetFn({
      data: { id: 'assistant_snippet_1', enabled: false },
    })
    expect(result).toEqual({ id: 'assistant_snippet_1' })
    expect(hoisted.updateSnippet).toHaveBeenCalledWith(
      'assistant_snippet_1',
      {
        title: undefined,
        content: undefined,
        availability: undefined,
        enabled: false,
      },
      expect.any(Function)
    )
  })
})

describe('deleteSnippetFn', () => {
  it('deletes by id', async () => {
    const result = await deleteSnippetFn({ data: { id: 'assistant_snippet_1' } })
    expect(result).toEqual({ id: 'assistant_snippet_1' })
    expect(hoisted.deleteSnippet).toHaveBeenCalledWith('assistant_snippet_1', expect.any(Function))
  })
})
