import { createFileRoute, redirect } from '@tanstack/react-router'
import { redirectMovedAi } from '@/lib/shared/moved-route'
import { adminPageHead } from '@/lib/client/admin-head'

/**
 * The module has no page of its own: it opens on the first tab the viewer can
 * open. An old link with `?tab=` (this path once led to the Agent page) opens
 * that tab.
 */
export const Route = createFileRoute('/admin/settings/ai')({
  head: adminPageHead('Quackback AI settings'),
  beforeLoad: async ({ context, location }) => {
    if (new URLSearchParams(location.searchStr).has('tab')) redirectMovedAi('agent', location)
    // Loaded here so the settings page registry stays out of the entry chunk.
    const { aiModuleLandingPath } = await import('@/lib/shared/settings-nav-sections')
    const to = aiModuleLandingPath(new Set(context.permissions ?? []))
    throw redirect({ to: to as '/admin/settings/ai/setup', replace: true })
  },
})
