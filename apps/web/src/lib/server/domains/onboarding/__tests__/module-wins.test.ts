import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SetupState } from '@/lib/shared/db-types'

const hoisted = vi.hoisted(() => ({
  detected: {} as Record<string, string | null>,
  detectCalls: [] as string[][],
  stored: null as SetupState | null,
  events: [] as { name: string; outcome?: string }[],
  failWrite: false,
}))

vi.mock('@/lib/server/activation-wins', () => ({
  detectModuleWins: async (_state: unknown, modules: string[]) => {
    hoisted.detectCalls.push(modules)
    return Object.fromEntries(modules.map((module) => [module, hoisted.detected[module] ?? null]))
  },
  moduleWinOutcome: (module: string) =>
    ({ feedback: 'product_feedback', support: 'customer_support' })[module],
}))
vi.mock('@/lib/server/setup-state', () => ({
  mutateSetupStateAtomic: async <T>(
    mutate: (state: SetupState) => { state: SetupState; value: T }
  ) => {
    if (hoisted.failWrite) throw new Error('lock timeout')
    const result = mutate(hoisted.stored!)
    hoisted.stored = result.state
    return { value: result.value }
  },
}))
vi.mock('@/lib/server/plg-events', () => ({
  emitPlgEvent: async (event: { name: string; outcome?: string }) => {
    hoisted.events.push(event)
  },
}))

const { resolveModuleWins } = await import('../module-wins')

const AT = '2026-12-02T09:00:00.000Z'
const LATER = '2026-12-03T09:00:00.000Z'
const identity = { workspaceId: 'workspace_acme', principalId: 'principal_owner' }

function state(firstWins?: Record<string, string>): SetupState {
  return {
    version: 2,
    steps: { core: true, workspace: true },
    activationMilestones: firstWins ? { firstWins } : {},
  } as SetupState
}

beforeEach(() => {
  hoisted.detected = {}
  hoisted.detectCalls = []
  hoisted.stored = state()
  hoisted.events = []
  hoisted.failWrite = false
})

describe('module first wins', () => {
  it('stamps each module found once and records first_win_reached with its outcome', async () => {
    hoisted.detected = { support: AT }
    const wins = await resolveModuleWins(hoisted.stored, ['feedback', 'support'], identity)
    expect(wins).toEqual({ support: AT })
    expect(hoisted.stored?.activationMilestones?.firstWins).toEqual({ support: AT })
    expect(hoisted.events).toEqual([{ name: 'first_win_reached', outcome: 'customer_support' }])
  })

  it('never looks up a module already stamped, and keeps its stamp', async () => {
    hoisted.stored = state({ support: AT })
    hoisted.detected = { support: LATER }
    const wins = await resolveModuleWins(hoisted.stored, ['feedback', 'support'], identity)
    expect(hoisted.detectCalls).toEqual([['feedback']])
    expect(wins).toEqual({ support: AT })
    expect(hoisted.events).toEqual([])
  })

  it('records nothing when another request stamped the module first', async () => {
    const seen = state()
    hoisted.stored = state({ feedback: AT })
    hoisted.detected = { feedback: LATER }
    const wins = await resolveModuleWins(seen, ['feedback'], identity)
    expect(hoisted.stored?.activationMilestones?.firstWins).toEqual({ feedback: AT })
    expect(hoisted.events).toEqual([])
    expect(wins.feedback).toBeTruthy()
  })

  it('still returns a win whose stamp failed to write, without recording it', async () => {
    hoisted.failWrite = true
    hoisted.detected = { feedback: AT }
    expect(await resolveModuleWins(hoisted.stored, ['feedback'], identity)).toEqual({
      feedback: AT,
    })
    expect(hoisted.events).toEqual([])
  })

  it('returns only the modules that are on, and only stored stamps when detection is off', async () => {
    hoisted.stored = state({ feedback: AT, support: AT })
    hoisted.detected = { helpCenter: LATER }
    expect(
      await resolveModuleWins(hoisted.stored, ['support', 'helpCenter'], identity, {
        detect: false,
      })
    ).toEqual({ support: AT })
    expect(hoisted.detectCalls).toEqual([])
  })
})
