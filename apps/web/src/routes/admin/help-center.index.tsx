import { createFileRoute } from '@tanstack/react-router'
import { HelpCenterList } from '@/components/admin/help-center/help-center-list'
import { helpCenterQueries } from '@/lib/client/queries/help-center'
import { helpCenterSearchSchema } from '@/components/admin/help-center/help-center-search'
import { canOpenAdminPage } from '@/lib/shared/admin-page-access'

export const Route = createFileRoute('/admin/help-center/')({
  loader: async ({ context, location }) => {
    const { queryClient } = context
    // A viewer who cannot manage the help center gets the no-access state
    // (from the layout) and no reads.
    if (!canOpenAdminPage(context.permissions ?? [], '/admin/help-center')) return {}
    // The article list the URL opens, read the way the finder reads it. The
    // deleted-items and performance views read other lists.
    const parsed = helpCenterSearchSchema.safeParse(location.search)
    const search = parsed.success ? parsed.data : null
    const articles =
      search && !search.deleted && !search.performance
        ? queryClient
            .ensureInfiniteQueryData(
              helpCenterQueries.articleList({
                categoryId: search.category,
                status: search.status,
                search: search.search,
                sort: search.sort ?? 'newest',
                languages: search.languages,
                language: search.language,
              })
            )
            .catch(() => undefined)
        : undefined
    // Warm categories so the finder's category list renders real data on
    // first paint instead of flipping from its empty-array default.
    await Promise.all([queryClient.ensureQueryData(helpCenterQueries.categories()), articles])
    return {}
  },
  component: HelpCenterIndexPage,
})

function HelpCenterIndexPage() {
  return (
    <div className="h-full">
      <HelpCenterList />
    </div>
  )
}
