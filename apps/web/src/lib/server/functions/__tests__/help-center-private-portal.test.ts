/**
 * A private portal keeps its help center from whoever it turns away, on every
 * read and not just the page: the public help center functions (portal and
 * widget) and feedback on an article answer "not found", as the page's
 * sign-in wall does. Whoever it lets in votes as the reader they are.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@tanstack/react-start', () => ({
  createServerOnlyFn: <T>(fn: T) => fn,
  createServerFn: () => {
    const chain = {
      validator: () => chain,
      handler: (fn: unknown) => fn,
    }
    return chain
  },
}))

const gate = vi.hoisted(() => ({ granted: true }))
vi.mock('../portal-access', () => ({
  resolvePortalAccessForRequest: async () =>
    gate.granted
      ? { granted: true, reason: 'public' }
      : { granted: false, reason: 'unauthenticated' },
}))
vi.mock('../auth-helpers', () => ({
  requireAuth: vi.fn(),
  getOptionalAuth: vi.fn().mockResolvedValue(null),
  policyActorFromAuth: vi.fn(async () => ({
    principalId: null,
    role: null,
    principalType: 'anonymous',
    segmentIds: new Set(),
  })),
  hasAuthCredentials: () => false,
}))
vi.mock('../widget-auth', () => ({ getOptionalWidgetAuth: vi.fn().mockResolvedValue(null) }))

const reads = vi.hoisted(() => ({
  listPublicCategoriesForLocale: vi.fn(async () => [] as unknown[]),
  listPublicCategoriesWithFallback: vi.fn(async () => [] as unknown[]),
  recordArticleFeedback: vi.fn(async (..._args: unknown[]) => 'feedback_1'),
}))
vi.mock('@/lib/server/domains/help-center/help-center-locale.query', () => ({
  listPublicCategoriesForLocale: reads.listPublicCategoriesForLocale,
  listPublicCategoriesWithFallback: reads.listPublicCategoriesWithFallback,
}))
vi.mock('@/lib/server/domains/settings/settings.service', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/domains/settings/settings.service')>()),
  getHelpCenterConfig: vi.fn(async () => ({
    locales: { default: 'en', additional: [], chrome: {} },
  })),
}))
vi.mock('@/lib/server/domains/help-center/help-center.service', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('@/lib/server/domains/help-center/help-center.service')
  >()),
  recordArticleFeedback: reads.recordArticleFeedback,
}))

const { listPublicCategoriesFn, recordArticleFeedbackFn } = await import('../help-center')
const { widgetListPublicCategoriesFn } = await import('../widget/help')

type Fn = (args: { data: Record<string, unknown> }) => Promise<unknown>
const lists: Array<[string, () => Promise<unknown>]> = [
  ['listPublicCategoriesFn', () => (listPublicCategoriesFn as unknown as Fn)({ data: {} })],
  [
    'widgetListPublicCategoriesFn',
    () => (widgetListPublicCategoriesFn as unknown as Fn)({ data: {} }),
  ],
]
const recordFeedback = () =>
  (recordArticleFeedbackFn as unknown as Fn)({
    data: { articleId: 'kb_article_01h455vb4pex5vsknk084sn02q', helpful: true },
  })

const ANONYMOUS_READER = expect.objectContaining({ principalType: 'anonymous' })

beforeEach(() => {
  gate.granted = true
  for (const fn of Object.values(reads)) fn.mockClear()
})

describe('public help center reads on a private portal', () => {
  it.each(lists)('%s answers a caller the portal lets in', async (_, call) => {
    await expect(call()).resolves.toBeDefined()
  })

  it.each(lists)('%s comes back empty to a caller the portal turns away', async (_, call) => {
    gate.granted = false
    expect(await call()).toEqual([])
    for (const fn of Object.values(reads)) expect(fn).not.toHaveBeenCalled()
  })

  it('records article feedback from a caller the portal lets in', async () => {
    await expect(recordFeedback()).resolves.toMatchObject({ success: true })
  })

  it('refuses article feedback from a caller the portal turns away', async () => {
    gate.granted = false
    await expect(recordFeedback()).rejects.toMatchObject({ code: 'HELP_CENTER_NOT_FOUND' })
    expect(reads.recordArticleFeedback).not.toHaveBeenCalled()
  })

  it('records article feedback as a vote from the reader', async () => {
    await recordFeedback()
    expect(reads.recordArticleFeedback.mock.calls[0]?.[3]).toMatchObject({
      visibleTo: ANONYMOUS_READER,
    })
  })
})
