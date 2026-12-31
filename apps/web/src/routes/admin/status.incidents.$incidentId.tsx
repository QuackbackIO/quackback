import { createFileRoute } from '@tanstack/react-router'
import { IncidentPage } from '@/components/admin/status/incidents/incident-page'

export const Route = createFileRoute('/admin/status/incidents/$incidentId')({
  component: IncidentDetailPage,
})

function IncidentDetailPage() {
  const { incidentId } = Route.useParams()
  return <IncidentPage incidentId={incidentId} />
}
