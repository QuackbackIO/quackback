import { useState, type ReactNode } from 'react'
import { FormattedMessage, useIntl } from 'react-intl'
import { useQueryClient, useSuspenseQuery } from '@tanstack/react-query'
import { Button } from '@/components/ui/button'
import { CreateBoardDialog } from '@/components/admin/settings/boards/create-board-dialog'
import type { LaunchTab } from '@/lib/shared/launch-tabs'
import { LaunchPlanCard } from './launch-plan-card'
import { useProductTour } from './product-tour'
import { launchStatusQuery, useLaunchTaskResolution } from './use-launch-plan'

/**
 * The whole launch plan: the same card Home shows, a tab for the workspace
 * and one per module that is on, with a way to replay the tour.
 */
export function LaunchPlanPage({
  firstWinAction,
}: {
  /** An action for a first-customer step that waits, such as sending a test message. */
  firstWinAction?: (tab: LaunchTab) => ReactNode
}) {
  const intl = useIntl()
  const tour = useProductTour()
  const queryClient = useQueryClient()
  const { data: status } = useSuspenseQuery(launchStatusQuery())
  const resolution = useLaunchTaskResolution()
  const [createBoardOpen, setCreateBoardOpen] = useState(false)

  return (
    <div
      lang={intl.locale}
      className="mx-auto w-full max-w-3xl space-y-6 px-4 pb-14 pt-8 sm:px-6 sm:pt-10"
    >
      <header className="flex flex-wrap items-end justify-between gap-3">
        <h1 className="text-2xl font-semibold">
          <FormattedMessage id="onboarding.launch.name" defaultMessage="Launch plan" />
        </h1>
        <Button variant="outline" onClick={() => tour?.start()}>
          <FormattedMessage id="onboarding.tour.replay" defaultMessage="Replay the tour" />
        </Button>
      </header>
      <LaunchPlanCard
        status={status}
        headingLevel={2}
        title={false}
        pending={resolution.isPending}
        firstWinAction={firstWinAction}
        onCreateBoard={() => setCreateBoardOpen(true)}
        onSkip={(taskId, skipped) =>
          resolution.mutate({ taskId, resolution: skipped ? 'dismissed' : null })
        }
      />
      <CreateBoardDialog
        open={createBoardOpen}
        onOpenChange={setCreateBoardOpen}
        redirectOnCreate={false}
        onCreated={() => {
          void queryClient.invalidateQueries({ queryKey: ['admin', 'onboarding'] })
        }}
      />
    </div>
  )
}
