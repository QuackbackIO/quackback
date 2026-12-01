import { createFileRoute } from '@tanstack/react-router'
import { redirectMovedAi } from '@/lib/shared/moved-route'
import { adminPageHead } from '@/lib/client/admin-head'

/** Retired path: connectors are MCP servers on the Quackback AI Actions tab. */
export const Route = createFileRoute('/admin/settings/connectors')({
  head: adminPageHead('Connectors settings'),
  beforeLoad: ({ location }) => redirectMovedAi('connectors', location),
})
