// @vitest-environment happy-dom
import { describe, it, expect, vi } from 'vitest'
import { renderHook } from '@testing-library/react'

const settings = vi.hoisted(() => ({ current: null as unknown }))
vi.mock('@/lib/client/hooks/use-root-context', () => ({
  useWorkspaceSettings: () => settings.current,
}))

import { useWorkspaceLauncherUpdates } from '../use-workspace-announces'

function launcherUpdates(publicWidgetConfig: unknown) {
  settings.current = { publicWidgetConfig }
  return renderHook(() => useWorkspaceLauncherUpdates()).result.current
}

describe('useWorkspaceLauncherUpdates', () => {
  it('is card when the widget is on and announces new updates', () => {
    expect(launcherUpdates({ enabled: true, changelog: { announceOnLauncher: true } })).toBe('card')
  })

  it('is dot when the widget is on and does not announce them', () => {
    expect(launcherUpdates({ enabled: true, changelog: { announceOnLauncher: false } })).toBe('dot')
    expect(launcherUpdates({ enabled: true })).toBe('dot')
  })

  it('is null when the widget is off or shows no Changelog tab', () => {
    expect(launcherUpdates({ enabled: false, changelog: { announceOnLauncher: true } })).toBeNull()
    expect(
      launcherUpdates({
        enabled: true,
        tabs: { changelog: false },
        changelog: { announceOnLauncher: false },
      })
    ).toBeNull()
    expect(launcherUpdates(undefined)).toBeNull()
  })
})
