import { useEffect, useRef, useState, type RefObject } from 'react'
import { useIntl } from 'react-intl'
import { useMutation, useQuery, useQueryClient, useSuspenseQuery } from '@tanstack/react-query'
import { HOME_WIN_HEADING_ID, HomeFirstWin, winTitleMessage } from './home-first-win'
import { LAUNCH_CARD_HEADING_ID, LaunchPlanCard, stepAnnouncement } from './launch-plan-card'
import { useLeftHome } from './left-home'
import { HOME_GREETING_ID } from './home-greeting'
import { HomeTourPrompt } from './home-tour-prompt'
import { useProductTour } from '@/components/onboarding/product-tour'
import {
  getOnboardingProgressFn,
  getWinCardFn,
  dismissWinCardFn,
  dismissTourOfferFn,
} from '@/lib/server/functions/onboarding-progress'
import { CreateBoardDialog } from '@/components/admin/settings/boards/create-board-dialog'
import type { LaunchTask } from '@/lib/shared/launch-checklist'
import {
  WIN_SHOWN_MARKER,
  launchPlanShown,
  launchTabs,
  pendingWinCards,
  type LaunchModule,
} from '@/lib/shared/launch-tabs'
import { adminOverviewQueries } from '@/lib/client/queries/admin-overview'
import {
  launchStatusQuery,
  onboardingProgressQuery,
  useLaunchTaskResolution,
} from './use-launch-plan'

const PROGRESS_KEY = onboardingProgressQuery().queryKey
const WIN_CARD_KEY = ['onboarding', 'win-card'] as const
type Progress = Awaited<ReturnType<typeof getOnboardingProgressFn>>

/** What Home's first-run area shows: the plan at a step, the win, or nothing. */
type AreaView = { key: string; focus: string; announce: string }

/**
 * When the area changes in place (a step completes, the first win arrives,
 * Dismiss), move focus to the new card's heading if focus was in the old
 * card, and say what changed through one polite live region.
 */
function useInPlaceChange(area: RefObject<HTMLDivElement | null>, view: AreaView | null) {
  const focusInside = useRef(false)
  const shown = useRef(view?.key)
  const [announcement, setAnnouncement] = useState('')
  useEffect(() => {
    const inside = (node: EventTarget | null) => area.current?.contains(node as Node) ?? false
    const track = (event: FocusEvent) => {
      focusInside.current = inside(event.target)
    }
    // Focus can land in the plan before this effect runs (the effect runs
    // after paint), and that focusin is never heard, so start from where it is.
    focusInside.current = inside(document.activeElement)
    document.addEventListener('focusin', track)
    return () => document.removeEventListener('focusin', track)
  }, [area])
  useEffect(() => {
    // Wait while the next view is still loading, so it changes once.
    if (!view || shown.current === view.key) return
    const first = shown.current === undefined
    shown.current = view.key
    if (first) return
    setAnnouncement(view.announce)
    const active = document.activeElement
    const lost = !active || active === document.body || area.current?.contains(active)
    if (focusInside.current && lost) document.getElementById(view.focus)?.focus()
  }, [area, view])
  return announcement
}

/**
 * Home's first-run area: a module's first-win card, newest first, then the
 * launch plan card. The plan stays until every module tab has its first
 * customer and each win card is dismissed, or the launch window ends.
 */
export function HomeGettingStarted({
  member = false,
}: {
  portalUrl?: string
  /** A teammate's first run: the tour offer only, never the owner's plan or win. */
  member?: boolean
}) {
  const intl = useIntl()
  const queryClient = useQueryClient()
  const area = useRef<HTMLDivElement>(null)
  const [createBoardOpen, setCreateBoardOpen] = useState(false)
  // A teammate only needs the launch window, so nothing polls for them.
  const statusQuery = useSuspenseQuery(launchStatusQuery({ poll: !member }))
  const progress = useQuery({ ...onboardingProgressQuery(), enabled: !member })
  const resolutionMutation = useLaunchTaskResolution()
  const status = statusQuery.data

  // The win card waits for this person's markers, so a dismissed one never flashes.
  const winModule = !member && progress.data ? pendingWinCards(status, progress.data)[0] : undefined
  const winCard = useQuery({
    queryKey: [...WIN_CARD_KEY, winModule] as const,
    queryFn: () => getWinCardFn({ data: { module: winModule! } }),
    enabled: winModule != null,
    staleTime: 60_000,
  })
  const winLoading = winModule != null && winCard.isPending
  const dismissWin = useMutation({
    mutationFn: (module: LaunchModule) => dismissWinCardFn({ data: { module } }),
    // The card goes as the person dismisses; the plan, dock and Help item
    // follow when it was the last one keeping them.
    onMutate: (module) => {
      queryClient.setQueryData([...WIN_CARD_KEY, module], null)
      queryClient.setQueryData<Progress>(PROGRESS_KEY, (current) => ({
        ...current,
        [WIN_SHOWN_MARKER[module]]: new Date().toISOString(),
      }))
    },
  })
  const planShown = !member && Boolean(progress.data) && launchPlanShown(status, progress.data)
  // A first customer is real data: Home's counts catch up without a reload.
  const wins = Object.keys(status.firstWins ?? {}).length
  const hadWins = useRef(wins)
  useEffect(() => {
    if (wins > hadWins.current) {
      void queryClient.invalidateQueries({ queryKey: adminOverviewQueries.get().queryKey })
    }
    hadWins.current = wins
  }, [wins, queryClient])
  const tabs = launchTabs(status)
  const openTab = tabs.tabs.find((tab) => tab.id === tabs.openTab)!
  // The step the plan led with last time, to say it is done when the plan moves on.
  const lastStep = useRef<LaunchTask | null>(openTab.next)
  const view: AreaView | null = winLoading
    ? null
    : winCard.data
      ? {
          key: `win:${winCard.data.module}`,
          focus: HOME_WIN_HEADING_ID,
          announce: intl.formatMessage(winTitleMessage(winCard.data.summary, winCard.data.module)),
        }
      : planShown && openTab.next
        ? {
            key: `plan:${openTab.id}:${openTab.next.id}`,
            focus: LAUNCH_CARD_HEADING_ID,
            announce: stepAnnouncement(intl, lastStep.current, openTab.next, openTab.steps),
          }
        : { key: 'none', focus: HOME_GREETING_ID, announce: '' }
  useEffect(() => {
    if (planShown) lastStep.current = openTab.next
  })
  const announcement = useInPlaceChange(area, view)

  return (
    <>
      <div ref={area} className="space-y-6 empty:hidden">
        {winCard.data && winModule ? (
          <HomeFirstWin
            summary={winCard.data.summary}
            module={winModule}
            pending={dismissWin.isPending}
            onDismiss={() => dismissWin.mutate(winModule)}
          />
        ) : null}
        {planShown ? (
          <LaunchPlanCard
            status={status}
            pending={resolutionMutation.isPending}
            onCreateBoard={() => setCreateBoardOpen(true)}
            onSkip={(taskId, skipped) =>
              resolutionMutation.mutate({ taskId, resolution: skipped ? 'dismissed' : null })
            }
          />
        ) : null}
      </div>
      <div aria-live="polite" className="sr-only">
        {announcement}
      </div>
      <CreateBoardDialog
        open={createBoardOpen}
        onOpenChange={setCreateBoardOpen}
        redirectOnCreate={false}
        onCreated={() => {
          void queryClient.invalidateQueries({ queryKey: ['admin', 'onboarding'] })
        }}
      />
    </>
  )
}

/**
 * The one-time tour offer, the last block on Home: in the launch window, until
 * this person takes the tour or says Not now, and for the owner only until the
 * first win ends the first run.
 */
export function HomeTourOffer({ member = false }: { member?: boolean }) {
  const tour = useProductTour()
  const queryClient = useQueryClient()
  const progress = useQuery(onboardingProgressQuery())
  const status = useQuery(launchStatusQuery({ poll: !member }))
  const dismissTour = useMutation({
    mutationFn: () => dismissTourOfferFn(),
    onMutate: () => {
      queryClient.setQueryData<Progress>(PROGRESS_KEY, (current) => ({
        ...current,
        tourDismissedAt: new Date().toISOString(),
      }))
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: PROGRESS_KEY }),
  })
  // On a phone the tour's stops are behind the menu drawer, so it is not offered.
  const [narrow, setNarrow] = useState(false)
  useEffect(() => {
    setNarrow(window.matchMedia?.('(max-width: 639px)').matches ?? false)
  }, [])
  // The owner's tour waits until they first leave Home, so it never competes
  // with the launch plan in their first session.
  const leftHome = useLeftHome()
  const shown =
    !narrow &&
    status.data?.inLaunchWindow === true &&
    (member || (leftHome && launchPlanShown(status.data, progress.data))) &&
    Boolean(progress.data) &&
    !progress.data?.tourSeenAt &&
    !progress.data?.tourDismissedAt
  if (!shown) return null
  return (
    <HomeTourPrompt
      pending={dismissTour.isPending}
      onDismiss={() => dismissTour.mutate()}
      onStart={() => tour?.start()}
    />
  )
}
