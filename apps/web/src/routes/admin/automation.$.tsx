import { createFileRoute, notFound } from '@tanstack/react-router'

/**
 * Retired paths: the Agent (once Assistant), Copilot, Skills and Connectors
 * pages moved from /admin/automation into Settings and are tabs of Quackback
 * AI now. One catch-all serves their old URLs, so the route tree every page
 * loads carries one small route for them, not six. The query string (a
 * `?tab=`, an OAuth result) travels with the visit.
 */
export const Route = createFileRoute('/admin/automation/$')({
  beforeLoad: async ({ params, location }) => {
    const { redirectRetiredAiPage } = await import('@/lib/shared/ai-settings-paths')
    const path = params._splat ?? ''
    redirectRetiredAiPage(path === 'assistant' ? 'agent' : path, location)
    throw notFound()
  },
})
