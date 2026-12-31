import { useEffect } from 'react'
import { recordPlgEvent } from '@/lib/client/plg-events'
import { useSessionContext } from '@/lib/client/hooks/use-root-context'
import type { LaunchTabs } from '@/lib/shared/launch-tabs'

const STORAGE_PREFIX = 'quackback:launch-steps-done:'

/**
 * Records `launch_step_done` once for each step the owner finishes, as the
 * plan card first sees it done. The steps already done the first time the
 * card loads in a browser are its starting point, never events: setup's own
 * steps, and steps done before this was recorded, do not count.
 */
export function useStepDoneEvents(plan: LaunchTabs) {
  const userId = useSessionContext()?.user?.id
  const done = plan.tabs
    .flatMap((tab) => tab.steps)
    .filter((task) => task.isCompleted && !task.isReady && task.classification !== 'first_win')
    .map((task) => task.id)
  const key = done.join(',')
  useEffect(() => {
    if (!userId) return
    const ids = key ? key.split(',') : []
    const storageKey = `${STORAGE_PREFIX}${userId}`
    try {
      const stored = localStorage.getItem(storageKey)
      const seen = new Set(stored === null ? ids : (JSON.parse(stored) as string[]))
      for (const id of ids) {
        if (seen.has(id)) continue
        recordPlgEvent({ name: 'launch_step_done', surface: 'launch_plan', actionId: id })
        seen.add(id)
      }
      localStorage.setItem(storageKey, JSON.stringify([...seen]))
    } catch {
      // Storage can be unavailable; analytics then misses a step, never the plan.
    }
  }, [key, userId])
}
