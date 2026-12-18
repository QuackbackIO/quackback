import { createFileRoute } from '@tanstack/react-router'
import { MonitorFormPage } from '@/components/admin/status/monitors/monitor-form'

export const Route = createFileRoute('/admin/status/monitors/$monitorId_/edit')({
  component: EditMonitorPage,
})

function EditMonitorPage() {
  const { monitorId } = Route.useParams()
  return <MonitorFormPage monitorId={monitorId} />
}
