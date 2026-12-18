import { createFileRoute, notFound } from '@tanstack/react-router'

/**
 * The retired AI settings pages (Agent, Copilot, Skills, Connectors and a
 * connector's page) are tabs of Quackback AI now, and the module's own URL
 * (/admin/settings/ai) has no page. One catch-all serves all of those URLs, so
 * the route tree every page loads carries one small route for them, not six.
 * Every other unknown settings path is still not found.
 */
export const Route = createFileRoute('/admin/settings/$')({
  beforeLoad: async ({ params, location }) => {
    const { redirectRetiredAiPage } = await import('@/lib/shared/ai-settings-paths')
    redirectRetiredAiPage(params._splat ?? '', location)
    throw notFound()
  },
})
