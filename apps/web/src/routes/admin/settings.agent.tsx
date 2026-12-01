import { createFileRoute } from '@tanstack/react-router'
import { redirectMovedAi } from '@/lib/shared/moved-route'
import { adminPageHead } from '@/lib/client/admin-head'

/** Retired path: the Agent page is now the Quackback AI tabs; `?tab=` picks the tab. */
export const Route = createFileRoute('/admin/settings/agent')({
  head: adminPageHead('Agent settings'),
  beforeLoad: ({ location }) => redirectMovedAi('agent', location),
})
