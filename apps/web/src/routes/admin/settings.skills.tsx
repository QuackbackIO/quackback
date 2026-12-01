import { createFileRoute } from '@tanstack/react-router'
import { redirectMovedAi } from '@/lib/shared/moved-route'
import { adminPageHead } from '@/lib/client/admin-head'

/** Retired path: Skills is a tab of Quackback AI. */
export const Route = createFileRoute('/admin/settings/skills')({
  head: adminPageHead('Skills settings'),
  beforeLoad: ({ location }) => redirectMovedAi('skills', location),
})
