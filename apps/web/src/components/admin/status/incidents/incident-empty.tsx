/** The incident page's loading and not-found states. */
import { Link } from '@tanstack/react-router'
import { useIntl } from 'react-intl'
import { QuestionMarkCircleIcon } from '@heroicons/react/24/outline'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { EmptyState } from '@/components/shared/empty-state'

/** The page for an id that names no incident. */
export function IncidentNotFound() {
  const intl = useIntl()
  return (
    <EmptyState
      icon={QuestionMarkCircleIcon}
      title={intl.formatMessage({
        id: 'admin.status.incidents.notFound',
        defaultMessage: 'This incident does not exist',
      })}
      action={
        <Button variant="outline" size="sm" asChild>
          <Link to="/admin/status" search={{ view: 'open' }}>
            {intl.formatMessage({
              id: 'admin.status.incidents.all',
              defaultMessage: 'All incidents',
            })}
          </Link>
        </Button>
      }
    />
  )
}

export function IncidentPageSkeleton() {
  return (
    <div className="max-w-5xl w-full p-6 space-y-3">
      <Skeleton className="h-8 w-64" />
      <Skeleton className="h-24 w-full" />
      <Skeleton className="h-48 w-full" />
    </div>
  )
}
