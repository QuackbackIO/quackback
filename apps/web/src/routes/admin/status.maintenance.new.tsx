import { createFileRoute } from '@tanstack/react-router'
import { MaintenanceWindowPage } from '@/components/admin/status/maintenance/maintenance-window-editor'

export const Route = createFileRoute('/admin/status/maintenance/new')({
  component: NewMaintenanceWindowPage,
})

function NewMaintenanceWindowPage() {
  return <MaintenanceWindowPage windowId={null} />
}
