import { createFileRoute, redirect } from '@tanstack/react-router'
import { z } from 'zod'
import { StatusAdmin } from '@/components/admin/status'
import { getFirstEnabledAdminProductPath, isProductEnabled } from '@/lib/shared/types/settings'
import { seedAdminAreas } from '@/lib/shared/i18n'

const searchSchema = z.object({
  // `components` is the Services view's old name; it opens Monitors.
  view: z
    .enum([
      'overview',
      'open',
      'maintenance',
      'all',
      'monitors',
      'components',
      'templates',
      'subscribers',
    ])
    .optional(),
  // An incident's old editor link (`?incident=<id>`): it opens the incident's page.
  incident: z.string().optional(),
})

export const Route = createFileRoute('/admin/status')({
  validateSearch: searchSchema,
  beforeLoad: ({ context, search }) => {
    if (!isProductEnabled(context.settings?.featureFlags, 'status')) {
      throw redirect({ to: getFirstEnabledAdminProductPath(context.settings?.featureFlags) })
    }
    if (search.incident) {
      throw redirect({
        to: '/admin/status/incidents/$incidentId',
        params: { incidentId: search.incident },
        replace: true,
      })
    }
  },
  loader: ({ context }) =>
    seedAdminAreas(context.personLocale, 'adminHelpCenter', 'adminStatusLinks'),
  component: StatusPage,
})

function StatusPage() {
  return (
    <div className="h-full">
      <StatusAdmin />
    </div>
  )
}
