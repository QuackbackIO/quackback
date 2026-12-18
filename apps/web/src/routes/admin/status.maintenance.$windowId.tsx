import { createFileRoute } from '@tanstack/react-router'
import { MaintenanceWindowPage } from '@/components/admin/status/maintenance/maintenance-window-editor'

export const Route = createFileRoute('/admin/status/maintenance/$windowId')({
  component: EditMaintenanceWindowPage,
})

function EditMaintenanceWindowPage() {
  const { windowId } = Route.useParams()
  return <MaintenanceWindowPage windowId={windowId} />
}
