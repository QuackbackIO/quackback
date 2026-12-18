import { createFileRoute } from '@tanstack/react-router'
import { MonitorPage } from '@/components/admin/status/monitors/monitor-page'

export const Route = createFileRoute('/admin/status/monitors/$monitorId')({
  component: MonitorDetailPage,
})

function MonitorDetailPage() {
  const { monitorId } = Route.useParams()
  return <MonitorPage monitorId={monitorId} />
}
