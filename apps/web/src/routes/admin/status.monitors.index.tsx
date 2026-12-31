import { createFileRoute } from '@tanstack/react-router'
import { MonitorsListView } from '@/components/admin/status/monitors/monitors-list-view'

export const Route = createFileRoute('/admin/status/monitors/')({
  component: MonitorsListView,
})
