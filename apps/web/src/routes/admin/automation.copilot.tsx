import { createFileRoute } from '@tanstack/react-router'
import { redirectMovedAi } from '@/lib/shared/moved-route'
import { adminPageHead } from '@/lib/client/admin-head'

/** Retired path: this page lives under Settings. */
export const Route = createFileRoute('/admin/automation/copilot')({
  head: adminPageHead('Automation: Copilot'),
  beforeLoad: ({ location }) => redirectMovedAi('copilot', location),
})
