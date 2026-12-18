/** "Schedule maintenance": opens a new maintenance window in the editor. */
import { Link } from '@tanstack/react-router'
import { useIntl } from 'react-intl'
import { Button } from '@/components/ui/button'

export function ScheduleMaintenanceButton({
  variant = 'outline',
}: {
  variant?: 'default' | 'outline'
}) {
  const intl = useIntl()
  return (
    <Button size="sm" variant={variant} asChild>
      <Link to="/admin/status/maintenance/new">
        {intl.formatMessage({
          id: 'admin.status.maintenance.scheduleButton',
          defaultMessage: 'Schedule maintenance',
        })}
      </Link>
    </Button>
  )
}
