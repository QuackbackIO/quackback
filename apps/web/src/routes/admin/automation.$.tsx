import { createFileRoute, notFound } from '@tanstack/react-router'
import { redirectMoved } from '@/lib/shared/moved-route'

/**
 * Retired paths: the Agent (once Assistant), Copilot, Skills and Connectors
 * pages moved from /admin/automation into Settings. One catch-all sends their
 * old URLs to the old Settings URLs, which the settings catch-all sends on to
 * the Quackback AI tab, so the route tree every page loads carries one small
 * route for them, not six. The query string (a `?tab=`, an OAuth result)
 * travels with the visit.
 */
export const Route = createFileRoute('/admin/automation/$')({
  beforeLoad: ({ params, location }) => {
    const path = (params._splat ?? '').replace(/^assistant$/, 'agent')
    if (/^(agent|copilot|skills|connectors(\/[^/]+)?)$/.test(path)) {
      redirectMoved(
        `/admin/settings/${path.split('/').map(encodeURIComponent).join('/')}`,
        location
      )
    }
    throw notFound()
  },
})
