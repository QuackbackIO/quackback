import { Suspense, lazy } from 'react'
import { createFileRoute, Navigate } from '@tanstack/react-router'
import canvasCss from '@/components/admin/automation/workflow-builder/canvas.css?url'
import { Skeleton } from '@/components/ui/skeleton'
import { inboxTeamsQueryOptions } from '@/lib/client/queries/inbox-teams'
import { warmQuery } from '@/lib/client/queries/warm-query'
import { workflowDetailQuery } from '@/lib/client/queries/workflows'
import { settingsQueries } from '@/lib/client/queries/settings'
import type { FeatureFlags } from '@/lib/shared/types/settings'
import { useWorkspaceSettings } from '@/lib/client/hooks/use-root-context'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { assertSettingsPageAccess } from '@/lib/shared/settings-page-access'
import { seedAdminAreas } from '@/lib/shared/i18n'

const WorkflowBuilder = lazy(() =>
  import('@/components/admin/automation/workflow-builder/workflow-builder').then((m) => ({
    default: m.WorkflowBuilder,
  }))
)

// The trailing underscore on "settings_" escapes nesting under the settings
// layout (routes/admin/settings.tsx): this route renders fullscreen in the
// admin shell instead, like the help center article editor.
export const Route = createFileRoute('/admin/settings_/workflows/$workflowId')({
  // Direct loads include the editor in the server HTML, before the lazy
  // builder module runs. Link its styles in the initial document as well.
  head: () => ({ links: [{ rel: 'stylesheet', href: canvasCss }] }),
  beforeLoad: ({ context }) =>
    assertSettingsPageAccess(context.permissions, '/admin/settings/workflows/$workflowId'),
  loader: async ({ context, params }) => {
    await Promise.all([
      context.queryClient.fetchQuery({ ...workflowDetailQuery(params.workflowId), staleTime: 0 }),
      context.queryClient.ensureQueryData(settingsQueries.workflowAbandonedAutoClose()),
      // Include team names in the initial document. In-app navigation can
      // show the canvas immediately while useInboxTeams fills in the names.
      typeof window === 'undefined' && context.permissions?.includes(PERMISSIONS.MEMBER_VIEW)
        ? warmQuery(context.queryClient, inboxTeamsQueryOptions())
        : undefined,
    ])
    return seedAdminAreas(context.personLocale, 'adminAutomation', 'adminWorkflowBuilder')
  },
  component: WorkflowBuilderPage,
})

/** Gate behind the `supportInbox` flag, mirroring the workflows list route. */
function WorkflowBuilderPage() {
  const { workflowId } = Route.useParams()
  const settings = useWorkspaceSettings()
  const flags = settings?.featureFlags as FeatureFlags | undefined
  if (!flags?.supportInbox) {
    return <Navigate to="/admin/settings/ai/setup" />
  }
  return (
    <Suspense
      fallback={
        <div className="flex h-full flex-col gap-3 p-4">
          <Skeleton className="h-10 w-full rounded-md" />
          <Skeleton className="min-h-0 flex-1 rounded-lg" />
        </div>
      }
    >
      <WorkflowBuilder workflowId={workflowId} />
    </Suspense>
  )
}
