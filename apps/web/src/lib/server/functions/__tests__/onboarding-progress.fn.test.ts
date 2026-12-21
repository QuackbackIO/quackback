import { beforeEach, describe, expect, it, vi } from 'vitest'
import { PERMISSIONS, type PermissionKey } from '@/lib/shared/permissions'

const DAY = 86_400_000

vi.mock('@tanstack/react-start', () => ({
  createServerFn: () => {
    const chain: Record<string, unknown> = {}
    chain.validator = () => chain
    chain.handler = (handler: (args: { data?: unknown }) => Promise<unknown>) =>
      Object.assign((args?: { data?: unknown }) => handler(args ?? {}), chain)
    return chain
  },
}))

const hoisted = vi.hoisted(() => ({
  permissions: [] as string[],
  marks: [] as { userId: string; key: string }[],
  settings: null as { setupState: string; createdAt: Date } | null,
  /** The module wins the workspace's setup state has stamped. */
  wins: {} as Record<string, string>,
  summaryOutcome: null as string | null,
  progress: {} as Record<string, string>,
}))

vi.mock('../auth-helpers', () => ({
  requireAuth: async (options?: { permission?: string }) => {
    if (options?.permission && !hoisted.permissions.includes(options.permission)) {
      throw new Error(`Access denied: Requires permission '${options.permission}'`)
    }
    return { user: { id: 'user_caller' } }
  },
}))
vi.mock('@/lib/server/db', async (original) => ({
  ...(await original<typeof import('@/lib/server/db')>()),
  db: { query: { user: { findFirst: async () => ({ metadata: null }) } } },
}))
vi.mock('@/lib/server/domains/onboarding/first-win-summary', () => ({
  firstWinSummary: async (_state: unknown, outcome: string) => {
    hoisted.summaryOutcome = outcome
    return { kind: 'idea', name: 'Ana', href: '/admin/feedback?post=p' }
  },
}))
vi.mock('@/lib/server/onboarding-progress', () => ({
  readOnboardingProgress: () => hoisted.progress,
  markOnboardingProgress: async (userId: string, key: string) => {
    hoisted.marks.push({ userId, key })
    return true
  },
}))
vi.mock('../workspace', () => ({ getSettings: async () => hoisted.settings }))
vi.mock('@/lib/server/activation-wins', () => ({
  moduleWinOutcome: (module: string) =>
    ({
      feedback: 'product_feedback',
      support: 'customer_support',
      helpCenter: 'help_center',
      status: 'status_page',
    })[module],
}))

const {
  markTourSeenFn,
  dismissTourOfferFn,
  getWinCardFn,
  dismissWinCardFn,
  getLaunchWindowOpenFn,
} = await import('../onboarding-progress')

function workspace(createdAt: number, completedAt: number) {
  hoisted.settings = {
    createdAt: new Date(createdAt),
    setupState: JSON.stringify({
      version: 2,
      steps: {
        core: true,
        workspace: true,
        startingPoint: {
          outcome: 'product_feedback',
          resourceType: 'none',
          source: 'wizard',
          resolution: 'deferred',
          completedAt: new Date(completedAt).toISOString(),
        },
      },
      completedAt: new Date(completedAt).toISOString(),
      useCase: 'product_feedback',
      activationMilestones: { firstWins: hoisted.wins },
    }),
  }
}

beforeEach(() => {
  hoisted.permissions = [PERMISSIONS.MEMBER_VIEW as PermissionKey]
  hoisted.marks = []
  hoisted.settings = null
  hoisted.wins = {}
  hoisted.summaryOutcome = null
  hoisted.progress = {}
})

describe('tour markers', () => {
  it('refuse a caller who is not a team member', async () => {
    hoisted.permissions = []
    await expect(markTourSeenFn()).rejects.toThrow(/member\.view/)
    await expect(dismissTourOfferFn()).rejects.toThrow(/member\.view/)
    expect(hoisted.marks).toEqual([])
  })

  it('record seen and Not now separately for the caller', async () => {
    await markTourSeenFn()
    await dismissTourOfferFn()
    expect(hoisted.marks).toEqual([
      { userId: 'user_caller', key: 'tourSeenAt' },
      { userId: 'user_caller', key: 'tourDismissedAt' },
    ])
  })
})

describe('a module first-win card', () => {
  const feedback = { data: { module: 'feedback' as const } }
  const support = { data: { module: 'support' as const } }

  it('names a module win inside 30 days of setup, until it is dismissed', async () => {
    const now = Date.now()
    hoisted.wins = { support: new Date(now - DAY).toISOString() }
    workspace(now - 2 * DAY, now - 2 * DAY + 60_000)
    expect(await getWinCardFn(support)).toEqual({
      module: 'support',
      summary: { kind: 'idea', name: 'Ana', href: '/admin/feedback?post=p' },
    })
    // The record is found by the support rule, not the primary goal's.
    expect(hoisted.summaryOutcome).toBe('customer_support')
    // Reading it twice is fine: the card stays until Dismiss.
    expect(await getWinCardFn(support)).not.toBeNull()
    expect(hoisted.marks).toEqual([])
    await dismissWinCardFn(support)
    expect(hoisted.marks).toEqual([{ userId: 'user_caller', key: 'supportWinShownAt' }])
    hoisted.progress = { supportWinShownAt: new Date(now).toISOString() }
    expect(await getWinCardFn(support)).toBeNull()
  })

  it('names nothing for a module that has no first customer yet', async () => {
    const now = Date.now()
    hoisted.wins = { support: new Date(now - DAY).toISOString() }
    workspace(now - 2 * DAY, now - 2 * DAY)
    expect(await getWinCardFn(feedback)).toBeNull()
  })

  it('still celebrates a win after the 14-day plan, up to day 30', async () => {
    const now = Date.now()
    hoisted.wins = { feedback: new Date(now - DAY).toISOString() }
    workspace(now - 20 * DAY, now - 20 * DAY)
    expect(await getWinCardFn(feedback)).not.toBeNull()
    hoisted.wins = { feedback: new Date(now - DAY).toISOString() }
    workspace(now - 40 * DAY, now - 40 * DAY)
    expect(await getWinCardFn(feedback)).toBeNull()
  })

  it('never celebrates for an established workspace after an upgrade', async () => {
    const now = Date.now()
    hoisted.wins = { feedback: new Date(now - 300 * DAY).toISOString() }
    workspace(now - 400 * DAY, now - 60_000)
    expect(await getWinCardFn(feedback)).toBeNull()
  })

  it('ignores a win that predates setup', async () => {
    const now = Date.now()
    hoisted.wins = { feedback: new Date(now - 2 * DAY).toISOString() }
    workspace(now - 2 * DAY, now - DAY)
    expect(await getWinCardFn(feedback)).toBeNull()
  })

  it('is only read and dismissed by the team', async () => {
    hoisted.permissions = []
    await expect(getWinCardFn(feedback)).rejects.toThrow(/member\.view/)
    await expect(dismissWinCardFn(feedback)).rejects.toThrow(/member\.view/)
  })
})

describe('the launch window, for hiding the help launcher', () => {
  it('is open for a new workspace and closed for an established one', async () => {
    const now = Date.now()
    workspace(now - DAY, now - DAY)
    expect(await getLaunchWindowOpenFn()).toEqual({ open: true })
    workspace(now - 400 * DAY, now - 300 * DAY)
    expect(await getLaunchWindowOpenFn()).toEqual({ open: false })
  })

  it('is only read by the team', async () => {
    hoisted.permissions = []
    await expect(getLaunchWindowOpenFn()).rejects.toThrow(/member\.view/)
  })
})
