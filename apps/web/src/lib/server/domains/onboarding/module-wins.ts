/**
 * A first customer per module. The launch plan gives every module that is on
 * its own tab, ending in that module's first customer; this finds each one,
 * stamps it once in setup state, and records `first_win_reached` once.
 */
import type { LaunchWinModule, SetupState } from '@/lib/shared/db-types'
import { detectModuleWins, moduleWinOutcome } from '@/lib/server/activation-wins'
import { mutateSetupStateAtomic } from '@/lib/server/setup-state'
import { emitPlgEvent } from '@/lib/server/plg-events'
import { logger } from '@/lib/server/logger'

const log = logger.child({ component: 'module-wins' })

export type ModuleWins = Partial<Record<LaunchWinModule, string>>

/**
 * The first customer of each module that is on. A stamp, once stored, stands
 * even if the record behind it is deleted. A module without one is looked up;
 * any found is stamped, and its event recorded, by whichever request saw it
 * first. A failed stamp never hides the win: it is still returned. With
 * `detect: false` only stamps already stored count.
 */
export async function resolveModuleWins(
  state: SetupState | null,
  modules: readonly LaunchWinModule[],
  identity: { workspaceId: string; principalId: string } | null,
  options: { detect?: boolean } = {}
): Promise<ModuleWins> {
  const stored: ModuleWins = { ...state?.activationMilestones?.firstWins }
  const missing = options.detect === false ? [] : modules.filter((module) => !stored[module])
  if (missing.length === 0) return pick(stored, modules)

  const detected = await detectModuleWins(state, missing)
  const found = Object.fromEntries(
    Object.entries(detected).filter((entry): entry is [LaunchWinModule, string] => !!entry[1])
  ) as ModuleWins
  if (Object.keys(found).length === 0) return pick(stored, modules)

  let stamped: LaunchWinModule[] = []
  try {
    const result = await mutateSetupStateAtomic((current) => {
      const wins: ModuleWins = { ...current.activationMilestones?.firstWins }
      const added = (Object.keys(found) as LaunchWinModule[]).filter((module) => !wins[module])
      for (const module of added) wins[module] = found[module]
      return {
        state: {
          ...current,
          activationMilestones: { ...current.activationMilestones, firstWins: wins },
        },
        value: added,
      }
    })
    stamped = result.value
  } catch (error) {
    log.warn({ err: error }, 'module first win not stamped')
  }

  for (const module of stamped) {
    log.info({ module, reached_at: found[module] }, 'module first win reached')
    if (identity) {
      await emitPlgEvent(
        { name: 'first_win_reached', outcome: moduleWinOutcome(module, state) },
        identity
      )
    }
  }
  return pick({ ...found, ...stored }, modules)
}

function pick(wins: ModuleWins, modules: readonly LaunchWinModule[]): ModuleWins {
  const out: ModuleWins = {}
  for (const module of modules) if (wins[module]) out[module] = wins[module]
  return out
}
