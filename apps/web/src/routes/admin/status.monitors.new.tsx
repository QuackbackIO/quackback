import { createFileRoute } from '@tanstack/react-router'
import { z } from 'zod'
import { MonitorFormPage } from '@/components/admin/status/monitors/monitor-form'

export const Route = createFileRoute('/admin/status/monitors/new')({
  validateSearch: z.object({ group: z.string().optional() }),
  component: NewMonitorPage,
})

function NewMonitorPage() {
  const { group } = Route.useSearch()
  return <MonitorFormPage monitorId={null} defaultGroupId={group ?? null} />
}
