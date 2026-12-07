import { describe, expect, it, vi } from 'vitest'
import { createProberCoverageWatch, type ProberCoverageFacts } from '../prober-coverage'

const UNCHECKED: ProberCoverageFacts = { probedMonitors: true, liveLease: false }
const CHECKED: ProberCoverageFacts = { probedMonitors: true, liveLease: true }
const NONE: ProberCoverageFacts = { probedMonitors: false, liveLease: false }

function watchOver(sequence: ProberCoverageFacts[]) {
  const facts = [...sequence]
  const warn = vi.fn()
  const watch = createProberCoverageWatch({
    readFacts: async () => {
      const next = facts.shift()
      if (!next) throw new Error('no more facts')
      return next
    },
    warn,
  })
  return { watch, warn }
}

async function tick(watch: { tick(): Promise<void> }, times: number) {
  for (let i = 0; i < times; i++) await watch.tick()
}

describe('createProberCoverageWatch', () => {
  it('warns once checked monitors have had no live prober lease on two checks in a row', async () => {
    const { watch, warn } = watchOver([UNCHECKED, UNCHECKED])
    await watch.tick()
    // One check is not enough: a lease changes hands within 30 seconds, and a
    // prober picks up a new monitor a little after it is saved.
    expect(warn).not.toHaveBeenCalled()
    await watch.tick()
    expect(warn).toHaveBeenCalledTimes(1)
  })

  it('stays quiet while a prober holds a lease', async () => {
    const { watch, warn } = watchOver([CHECKED, CHECKED, CHECKED])
    await tick(watch, 3)
    expect(warn).not.toHaveBeenCalled()
  })

  it('stays quiet with no checked monitors, so a heartbeat-only install is not told off', async () => {
    const { watch, warn } = watchOver([NONE, NONE, NONE])
    await tick(watch, 3)
    expect(warn).not.toHaveBeenCalled()
  })

  it('needs the gap twice in a row, not twice in all', async () => {
    const { watch, warn } = watchOver([UNCHECKED, CHECKED, UNCHECKED, CHECKED])
    await tick(watch, 4)
    expect(warn).not.toHaveBeenCalled()
  })

  it('repeats the warning about once an hour while the gap lasts, not every check', async () => {
    const { watch, warn } = watchOver(Array.from({ length: 26 }, () => UNCHECKED))
    await tick(watch, 26)
    // Checks 2, 14 and 26 at a 5 minute interval.
    expect(warn).toHaveBeenCalledTimes(3)
  })

  it('starts counting again after a prober appears', async () => {
    const { watch, warn } = watchOver([UNCHECKED, UNCHECKED, CHECKED, UNCHECKED, UNCHECKED])
    await tick(watch, 5)
    expect(warn).toHaveBeenCalledTimes(2)
  })

  it('treats a failed read as no news: no warning and no throw', async () => {
    const { watch, warn } = watchOver([UNCHECKED])
    await watch.tick()
    await expect(watch.tick()).resolves.toBeUndefined()
    expect(warn).not.toHaveBeenCalled()
  })
})
