import { FormattedMessage } from 'react-intl'
import { createFileRoute } from '@tanstack/react-router'
import { z } from 'zod'
import { UsersContainer } from '@/components/admin/users/users-container'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { ExclamationCircleIcon } from '@heroicons/react/24/solid'
import { Button } from '@/components/ui/button'
import { errorMessage, useRouteErrorRetry } from '@/components/shared/error-page'
import { adminPageHead } from '@/lib/client/admin-head'
import { AdminPageGate } from '@/components/admin/admin-page-gate'
import { canOpenAdminPage } from '@/lib/shared/admin-page-access'
import { seedAdminAreas } from '@/lib/shared/i18n'

const searchSchema = z.object({
  search: z.string().optional(),
  verified: z.enum(['true', 'false']).optional(),
  dateFrom: z.string().optional(),
  dateTo: z.string().optional(),
  emailDomain: z.string().optional(),
  postCount: z.string().optional(),
  voteCount: z.string().optional(),
  commentCount: z.string().optional(),
  customAttrs: z.string().optional(),
  // Companies-tab filters, "key:op:value" parts (reserved keys: plan, mrr).
  companyAttrs: z.string().optional(),
  // Lifecycle view: absent = identified users, 'leads' = engaged anonymous
  // principals (the "All leads" nav entry), 'companies' = the companies
  // directory tab.
  lifecycle: z.enum(['leads', 'companies']).optional(),
  // Selected company id — flips the companies view to the company profile.
  company: z.string().optional(),
  sort: z
    .enum([
      'newest',
      'oldest',
      'most_active',
      'last_active',
      'most_posts',
      'most_comments',
      'most_votes',
      'name',
    ])
    .optional()
    .default('newest'),
  selected: z.string().optional(),
  segments: z.string().optional(),
  tags: z.string().optional(),
  // When set, /admin/users renders the Invitations view instead of the
  // signed-up users list. 'pending' is the deep-link target from the
  // Portal settings page; the view itself lets admins flip between
  // statuses without leaving the page.
  invites: z.enum(['pending', 'accepted', 'expired', 'all']).optional(),
})

export const Route = createFileRoute('/admin/users')({
  head: adminPageHead('Users'),
  validateSearch: searchSchema,
  // Note: No loaderDeps for the filter fields - the loader only runs on
  // initial route load for SSR (prefetching the default/unfiltered dataset).
  // Client-side filter changes are handled by UsersContainer's usePortalUsers
  // (combined with its placeholderData) instead of re-running this loader —
  // mirrors the documented pattern in src/routes/_portal/index.tsx.
  errorComponent: UsersErrorComponent,
  loader: async ({ context }) => {
    // Protected route - principal is guaranteed by parent's beforeLoad auth check
    const { principal, queryClient } = context as {
      principal: NonNullable<typeof context.principal>
      queryClient: typeof context.queryClient
    }

    // A viewer who cannot read people gets the no-access state and no reads.
    const permissions = context.permissions ?? []
    if (!canOpenAdminPage(permissions, '/admin/users')) {
      return { currentMemberRole: principal.role }
    }

    // Imported here rather than at the top: route loaders ship in the entry
    // chunk every page loads.
    const { warmUsersPage } = await import('@/lib/client/queries/users-page')
    await warmUsersPage(queryClient, permissions)

    return {
      ...(await seedAdminAreas(context.personLocale, 'adminPeople', 'adminTeamDialogs')),
      currentMemberRole: principal.role,
    }
  },
  component: () => (
    <AdminPageGate page="/admin/users">
      <UsersPage />
    </AdminPageGate>
  ),
})

function UsersErrorComponent({ error, reset }: { error: unknown; reset: () => void }) {
  const message = errorMessage(error)
  const tryAgain = useRouteErrorRetry(error, reset)
  return (
    <div className="flex items-center justify-center min-h-[400px] p-4">
      <Alert variant="destructive" className="max-w-2xl">
        <ExclamationCircleIcon className="h-4 w-4" />
        <AlertTitle>
          <FormattedMessage
            id="admin.shell.usersLoadError.title"
            defaultMessage="Failed to load users"
          />
        </AlertTitle>
        <AlertDescription className="mt-2">
          <p className="mb-4">{message}</p>
          <Button onClick={tryAgain} variant="outline" size="sm">
            <FormattedMessage id="admin.shell.usersLoadError.retry" defaultMessage="Try again" />
          </Button>
        </AlertDescription>
      </Alert>
    </div>
  )
}

function UsersPage() {
  const { currentMemberRole } = Route.useLoaderData()

  // Every read UsersContainer makes on load shares its query definition with
  // the loader's prefetch (QC-1), so none is a separate request after
  // hydration.
  return <UsersContainer currentMemberRole={currentMemberRole} />
}
