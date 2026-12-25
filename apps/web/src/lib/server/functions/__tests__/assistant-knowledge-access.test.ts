/**
 * The Agent/Copilot gate on knowledge documents and web pages, at the server
 * fn boundary: what a holder of each AI permission may add, change and
 * delete. The service fakes hand each stored item's current availability to
 * the fn's authorizer, as the real services do under their row lock, and
 * record a write only when it is let through.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { PERMISSIONS, type PermissionKey } from '@/lib/shared/permissions'
import {
  aiPermissionsForItemChange,
  canChangeAiItem,
  defaultAvailabilityFor,
} from '@/lib/shared/ai-permissions'

vi.mock('@tanstack/react-start', () => ({
  createServerFn: () => {
    let schema: { parse: (v: unknown) => unknown } | null = null
    let handler: ((args: { data: unknown }) => Promise<unknown>) | null = null
    const fn = async (args?: { data: unknown }) => {
      if (!handler) throw new Error('handler not registered')
      return handler({ data: schema ? schema.parse(args?.data) : args?.data })
    }
    fn.validator = (next: { parse: (v: unknown) => unknown }) => {
      schema = next
      return fn
    }
    fn.handler = (next: (args: { data: unknown }) => Promise<unknown>) => {
      handler = next
      return fn
    }
    return fn
  },
}))

type Sides = { agent: boolean; copilot: boolean }
const AGENT: Sides = { agent: true, copilot: false }
const COPILOT: Sides = { agent: false, copilot: true }
const BOTH: Sides = { agent: true, copilot: true }
const NEITHER: Sides = { agent: false, copilot: false }
const CUSTOMER = PERMISSIONS.AI_CUSTOMER_MANAGE
const TEAMMATE = PERMISSIONS.AI_TEAMMATE_MANAGE

const hoisted = vi.hoisted(() => ({
  requireAuth: vi.fn(),
  stored: {} as Record<string, { agent: boolean; copilot: boolean }>,
  writes: [] as string[],
}))
const { stored, writes } = hoisted

vi.mock('@/lib/server/functions/auth-helpers', async () =>
  (await import('./ai-auth-mock')).aiAuthHelpers(hoisted.requireAuth)
)

vi.mock('@/lib/server/domains/assistant/document.service', () => {
  class DocumentIngestError extends Error {}
  const locked = (id: string, authorize: ((c: Sides) => void) | undefined, what: string) => {
    authorize?.(hoisted.stored[id])
    hoisted.writes.push(`${what} ${id}`)
  }
  return {
    DocumentIngestError,
    renameAssistantDocument: async (id: string, _t: string, authorize?: (c: Sides) => void) =>
      locked(id, authorize, 'rename'),
    deleteAssistantDocument: async (id: string, authorize?: (c: Sides) => void) =>
      locked(id, authorize, 'delete'),
    dismissAssistantDocumentReplacement: async (id: string, authorize?: (c: Sides) => void) =>
      locked(id, authorize, 'dismiss'),
  }
})
vi.mock('@/lib/server/domains/assistant/document-list', () => ({
  listAssistantDocuments: async () => [],
}))
vi.mock('@/lib/server/domains/assistant/document-availability', () => ({
  getAssistantDocumentAvailability: async (id: string) => hoisted.stored[id] ?? null,
  setAssistantDocumentAvailability: async (
    id: string,
    _a: { agent: boolean; copilot: boolean },
    authorize?: (c: { agent: boolean; copilot: boolean }) => void
  ) => {
    authorize?.(hoisted.stored[id])
    hoisted.writes.push(`set ${id}`)
  },
}))
vi.mock('@/lib/server/domains/assistant/document-signed-upload', () => ({
  startAssistantDocumentUpload: async () => ({ mode: 'direct', uploadUrl: '/upload' }),
  confirmAssistantDocumentUpload: async (input: {
    availability: Sides
    replaceId?: string
    authorize?: (c: Sides) => void
  }) => {
    if (input.replaceId) input.authorize?.(hoisted.stored[input.replaceId])
    hoisted.writes.push(`confirm ${input.replaceId ?? JSON.stringify(input.availability)}`)
    return { id: 'assistant_document_new' }
  },
}))
vi.mock('@/lib/server/domains/assistant/web-source.service', async () => {
  const { WebsiteReadError, WebPageAlreadyAddedError } =
    await import('@/lib/server/domains/assistant/web-page-fetch')
  const locked = (id: string, authorize: ((c: Sides) => void) | undefined, what: string) => {
    authorize?.(hoisted.stored[id])
    hoisted.writes.push(`${what} ${id}`)
    return { id }
  }
  return {
    listWebSources: async () => [],
    addWebSourceFromUrl: async (input: { url: string; availability: Sides }) => {
      if (input.url.endsWith('/missing')) {
        throw new WebsiteReadError('not_found', new Error('URL returned status 404'))
      }
      if (input.url.endsWith('/broken')) throw new Error('database is down')
      if (input.url.endsWith('/held')) {
        throw new WebPageAlreadyAddedError(input.url, {
          id: 'assistant_website_docs',
          seedUrl: 'https://example.com/',
          mode: 'site',
          label: 'example.com',
        })
      }
      if (input.url.endsWith('/loose')) throw new WebPageAlreadyAddedError(input.url, null)
      hoisted.writes.push(`add ${JSON.stringify(input.availability)}`)
      return { id: 'assistant_web_source_new' }
    },
    setWebSourceEnabled: async (id: string, _e: boolean, authorize?: (c: Sides) => void) =>
      locked(id, authorize, 'toggle'),
    setWebSourceAvailability: async (id: string, _a: Sides, authorize?: (c: Sides) => void) =>
      locked(id, authorize, 'set'),
    deleteWebSource: async (id: string, authorize?: (c: Sides) => void) =>
      locked(id, authorize, 'delete'),
    listWebsites: async () => [],
    requestWebsiteSync: async (id: string, authorize?: (c: Sides) => void) =>
      locked(id, authorize, 'sync'),
    setWebsiteAvailability: async (id: string, _a: Sides, authorize?: (c: Sides) => void) =>
      locked(id, authorize, 'set site'),
    deleteWebsite: async (id: string, authorize?: (c: Sides) => void) =>
      locked(id, authorize, 'delete site'),
  }
})

vi.mock('@/lib/server/domains/assistant/website-drop-notices', () => ({
  listWebsiteDropNotices: async () => [
    { id: 'notice_docs', site: 'example.com/docs', holder: 'example.com' },
  ],
  dismissWebsiteDropNotice: async (id: string) => {
    hoisted.writes.push(`dismiss notice ${id}`)
  },
}))

import {
  confirmAssistantDocumentUploadFn,
  deleteAssistantDocumentFn,
  dismissAssistantDocumentReplacementFn,
  listAssistantDocumentsFn,
  renameAssistantDocumentFn,
  setAssistantDocumentAvailabilityFn,
  startAssistantDocumentUploadFn,
} from '../assistant-documents'
import {
  addWebSourceFn,
  deleteWebSourceFn,
  deleteWebsiteFn,
  listWebSourcesFn,
  listWebsitesFn,
  setWebsiteAvailabilityFn,
  syncWebsiteFn,
  setWebSourceAvailabilityFn,
  setWebSourceEnabledFn,
} from '../assistant-web-sources'
import { dismissWebsiteDropNoticeFn } from '../assistant-website-notices'
import { dashboardAuth } from './ai-auth-mock'

function as(...held: PermissionKey[]) {
  hoisted.requireAuth.mockResolvedValue(dashboardAuth(held))
}

beforeEach(() => {
  vi.clearAllMocks()
  writes.length = 0
  for (const key of Object.keys(stored)) delete stored[key]
  Object.assign(stored, {
    doc_agent: AGENT,
    doc_copilot: COPILOT,
    doc_both: BOTH,
    doc_neither: NEITHER,
    web_agent: AGENT,
    web_copilot: COPILOT,
    web_both: BOTH,
    site_agent: AGENT,
    site_copilot: COPILOT,
    site_both: BOTH,
  })
  as(CUSTOMER, TEAMMATE)
})

describe('the rule (aiPermissionsForItemChange)', () => {
  const cases: Array<[Sides | null, Sides | null, PermissionKey[]]> = [
    [null, AGENT, [CUSTOMER]],
    [null, COPILOT, [TEAMMATE]],
    [null, BOTH, [CUSTOMER, TEAMMATE]],
    [null, NEITHER, []],
    [COPILOT, null, [TEAMMATE]],
    [BOTH, null, [CUSTOMER, TEAMMATE]],
    // Taking a side off needs it, as does putting one on.
    [BOTH, COPILOT, [CUSTOMER, TEAMMATE]],
    [COPILOT, BOTH, [CUSTOMER, TEAMMATE]],
    [NEITHER, NEITHER, []],
  ]
  it.each(cases)('current %o, next %o needs %o', (current, next, needed) => {
    expect(aiPermissionsForItemChange(current, next)).toEqual(needed)
  })

  it('an item on neither side still needs some AI permission', () => {
    expect(canChangeAiItem(new Set(), NEITHER, null)).toBe(false)
    expect(canChangeAiItem(new Set([TEAMMATE]), NEITHER, null)).toBe(true)
  })

  it('a new item defaults to the sides its creator manages', () => {
    expect(defaultAvailabilityFor(new Set([CUSTOMER, TEAMMATE]))).toEqual(BOTH)
    expect(defaultAvailabilityFor(new Set([CUSTOMER]))).toEqual(AGENT)
    expect(defaultAvailabilityFor(new Set([TEAMMATE]))).toEqual(COPILOT)
  })
})

describe('knowledge documents', () => {
  it('lists for either AI permission', async () => {
    for (const held of [CUSTOMER, TEAMMATE]) {
      as(held)
      await expect(listAssistantDocumentsFn()).resolves.toBeDefined()
    }
  })

  it('a teammate AI manager cannot upload for the Agent, at start or confirm', async () => {
    as(TEAMMATE)
    const file = { fileName: 'a.pdf', mimeType: 'application/pdf' as const, byteSize: 10 }
    await expect(
      startAssistantDocumentUploadFn({ data: { ...file, availability: BOTH } })
    ).rejects.toThrow('Access denied')
    await expect(
      confirmAssistantDocumentUploadFn({
        data: {
          key: 'k',
          ticket: 't',
          fileName: 'a.pdf',
          mimeType: 'application/pdf',
          availability: AGENT,
        },
      })
    ).rejects.toThrow('Access denied')
    expect(writes).toEqual([])

    // With nothing asked for, their upload goes to Copilot only.
    await confirmAssistantDocumentUploadFn({
      data: { key: 'k', ticket: 't', fileName: 'a.pdf', mimeType: 'application/pdf' },
    })
    expect(writes).toEqual([`confirm ${JSON.stringify(COPILOT)}`])
  })

  it('Replace file, rename and delete need every side the document is on', async () => {
    as(TEAMMATE)
    for (const id of ['doc_agent', 'doc_both']) {
      await expect(
        startAssistantDocumentUploadFn({
          data: { fileName: 'a.pdf', mimeType: 'application/pdf', byteSize: 10, replaceId: id },
        })
      ).rejects.toThrow('Access denied')
      await expect(
        confirmAssistantDocumentUploadFn({
          data: {
            key: 'k',
            ticket: 't',
            fileName: 'a.pdf',
            mimeType: 'application/pdf',
            replaceId: id,
          },
        })
      ).rejects.toThrow('Access denied')
      await expect(renameAssistantDocumentFn({ data: { id, title: 'New' } })).rejects.toThrow(
        'Access denied'
      )
      await expect(deleteAssistantDocumentFn({ data: { id } })).rejects.toThrow('Access denied')
      await expect(dismissAssistantDocumentReplacementFn({ data: { id } })).rejects.toThrow(
        'Access denied'
      )
    }
    expect(writes).toEqual([])

    await renameAssistantDocumentFn({ data: { id: 'doc_copilot', title: 'New' } })
    await dismissAssistantDocumentReplacementFn({ data: { id: 'doc_copilot' } })
    await deleteAssistantDocumentFn({ data: { id: 'doc_copilot' } })
    await deleteAssistantDocumentFn({ data: { id: 'doc_neither' } })
    expect(writes).toEqual([
      'rename doc_copilot',
      'dismiss doc_copilot',
      'delete doc_copilot',
      'delete doc_neither',
    ])
  })

  it('setting availability needs the sides it is on and the sides it goes to', async () => {
    as(TEAMMATE)
    await expect(
      setAssistantDocumentAvailabilityFn({ data: { id: 'doc_copilot', availability: BOTH } })
    ).rejects.toThrow('Access denied')
    await expect(
      setAssistantDocumentAvailabilityFn({ data: { id: 'doc_both', availability: COPILOT } })
    ).rejects.toThrow('Access denied')
    expect(writes).toEqual([])
    await setAssistantDocumentAvailabilityFn({ data: { id: 'doc_copilot', availability: NEITHER } })

    as(CUSTOMER)
    await expect(
      setAssistantDocumentAvailabilityFn({ data: { id: 'doc_agent', availability: BOTH } })
    ).rejects.toThrow('Access denied')
    await setAssistantDocumentAvailabilityFn({ data: { id: 'doc_agent', availability: NEITHER } })

    as(CUSTOMER, TEAMMATE)
    await setAssistantDocumentAvailabilityFn({ data: { id: 'doc_copilot', availability: BOTH } })
    expect(writes).toEqual(['set doc_copilot', 'set doc_agent', 'set doc_copilot'])
  })
})

describe('web pages', () => {
  it('lists for either AI permission', async () => {
    for (const held of [CUSTOMER, TEAMMATE]) {
      as(held)
      await expect(listWebSourcesFn()).resolves.toBeDefined()
    }
  })

  it('adding for the Agent needs the customer AI permission; the default is the caller’s sides', async () => {
    as(TEAMMATE)
    await expect(
      addWebSourceFn({ data: { url: 'https://example.com/', availability: BOTH } })
    ).rejects.toThrow('Access denied')
    await addWebSourceFn({ data: { url: 'https://example.com/' } })
    as(CUSTOMER, TEAMMATE)
    await addWebSourceFn({ data: { url: 'https://example.com/' } })
    expect(writes).toEqual([`add ${JSON.stringify(COPILOT)}`, `add ${JSON.stringify(BOTH)}`])
  })

  it('adding returns the page, or why the address could not be read, as a value', async () => {
    as(CUSTOMER, TEAMMATE)
    await expect(addWebSourceFn({ data: { url: 'https://example.com/' } })).resolves.toEqual({
      ok: true,
      source: { id: 'assistant_web_source_new' },
    })
    await expect(addWebSourceFn({ data: { url: 'https://example.com/missing' } })).resolves.toEqual(
      { ok: false, reason: 'not_found' }
    )
    await expect(addWebSourceFn({ data: { url: 'https://example.com/held' } })).resolves.toEqual({
      ok: false,
      reason: 'already_added',
      url: 'https://example.com/held',
      website: {
        id: 'assistant_website_docs',
        seedUrl: 'https://example.com/',
        mode: 'site',
        label: 'example.com',
      },
    })
    await expect(addWebSourceFn({ data: { url: 'https://example.com/loose' } })).resolves.toEqual({
      ok: false,
      reason: 'already_added',
      url: 'https://example.com/loose',
      website: null,
    })
    // Anything but an unreadable address is still a failure, not a refusal.
    await expect(addWebSourceFn({ data: { url: 'https://example.com/broken' } })).rejects.toThrow(
      'database is down'
    )
  })

  it('toggling, setting availability and deleting need every side the page is on', async () => {
    as(TEAMMATE)
    for (const id of ['web_agent', 'web_both']) {
      await expect(setWebSourceEnabledFn({ data: { id, enabled: false } })).rejects.toThrow(
        'Access denied'
      )
      await expect(
        setWebSourceAvailabilityFn({ data: { id, availability: COPILOT } })
      ).rejects.toThrow('Access denied')
      await expect(deleteWebSourceFn({ data: { id } })).rejects.toThrow('Access denied')
    }
    await expect(
      setWebSourceAvailabilityFn({ data: { id: 'web_copilot', availability: BOTH } })
    ).rejects.toThrow('Access denied')
    expect(writes).toEqual([])

    await setWebSourceEnabledFn({ data: { id: 'web_copilot', enabled: false } })
    await deleteWebSourceFn({ data: { id: 'web_copilot' } })
    expect(writes).toEqual(['toggle web_copilot', 'delete web_copilot'])
  })
})

describe('websites', () => {
  it('lists, with the notices for removed websites, for either AI permission', async () => {
    for (const held of [CUSTOMER, TEAMMATE]) {
      as(held)
      await expect(listWebsitesFn()).resolves.toEqual({
        websites: [],
        dropNotices: [{ id: 'notice_docs', site: 'example.com/docs', holder: 'example.com' }],
      })
    }
  })

  it('without an AI permission, neither lists nor dismisses a notice', async () => {
    as()
    await expect(listWebsitesFn()).rejects.toThrow('Access denied')
    await expect(dismissWebsiteDropNoticeFn({ data: { id: 'notice_docs' } })).rejects.toThrow(
      'Access denied'
    )
    expect(writes).toEqual([])
  })

  it('dismisses a notice for either AI permission', async () => {
    for (const held of [CUSTOMER, TEAMMATE]) {
      as(held)
      await dismissWebsiteDropNoticeFn({ data: { id: 'notice_docs' } })
    }
    expect(writes).toEqual(['dismiss notice notice_docs', 'dismiss notice notice_docs'])
  })

  it('Sync now takes what changing the website takes: every side it or a page is on', async () => {
    as(TEAMMATE)
    for (const id of ['site_agent', 'site_both']) {
      await expect(syncWebsiteFn({ data: { id } })).rejects.toThrow('Access denied')
    }
    await syncWebsiteFn({ data: { id: 'site_copilot' } })
    as(CUSTOMER)
    await expect(syncWebsiteFn({ data: { id: 'site_both' } })).rejects.toThrow('Access denied')
    await syncWebsiteFn({ data: { id: 'site_agent' } })
    expect(writes).toEqual(['sync site_copilot', 'sync site_agent'])
  })

  it('Used by and delete need every side the website is on, and every side it goes to', async () => {
    as(TEAMMATE)
    await expect(
      setWebsiteAvailabilityFn({ data: { id: 'site_both', availability: COPILOT } })
    ).rejects.toThrow('Access denied')
    await expect(
      setWebsiteAvailabilityFn({ data: { id: 'site_copilot', availability: BOTH } })
    ).rejects.toThrow('Access denied')
    await expect(deleteWebsiteFn({ data: { id: 'site_agent' } })).rejects.toThrow('Access denied')
    expect(writes).toEqual([])
    await setWebsiteAvailabilityFn({ data: { id: 'site_copilot', availability: NEITHER } })
    await deleteWebsiteFn({ data: { id: 'site_copilot' } })
    expect(writes).toEqual(['set site site_copilot', 'delete site site_copilot'])
  })
})
