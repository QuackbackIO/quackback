import { createFileRoute, redirect } from '@tanstack/react-router'
import { StatusAdminViews } from '@/components/admin/status'
import { PERMISSIONS } from '@/lib/shared/permissions'

export const Route = createFileRoute('/admin/status/')({
  beforeLoad: ({ context, search }) => {
    const permissions = context.permissions ?? []
    // Monitors has its own page; a role that can only manage the page opens there.
    const managesOnly =
      !permissions.includes(PERMISSIONS.STATUS_PAGE_PUBLISH) &&
      permissions.includes(PERMISSIONS.STATUS_PAGE_MANAGE)
    if (
      search.view === 'monitors' ||
      search.view === 'components' ||
      (search.view === undefined && managesOnly)
    ) {
      throw redirect({
        to: '/admin/status/monitors',
        search: { incident: search.incident },
        replace: true,
      })
    }
  },
  component: StatusAdminViews,
})
