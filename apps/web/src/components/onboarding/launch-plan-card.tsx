import { useId, useState, type ReactNode } from 'react'
import { Link } from '@tanstack/react-router'
import { FormattedMessage, useIntl, type IntlShape, type MessageDescriptor } from 'react-intl'
import { CheckIcon, ChevronDownIcon } from '@heroicons/react/24/solid'
import { Button } from '@/components/ui/button'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { useBaseUrl } from '@/lib/client/hooks/use-root-context'
import {
  BRAND_STEP_ID,
  launchVisibilityHref,
  type LaunchPathGoal,
  type LaunchStatus,
  type LaunchTask,
} from '@/lib/shared/launch-checklist'
import { launchTabs, type LaunchTab, type LaunchTabId } from '@/lib/shared/launch-tabs'
import { LAUNCH_WINDOW_DAYS } from '@/lib/shared/launch-window'
import { launchTaskDoneLink, launchTaskWhy } from '@/lib/shared/launch-outcomes'
import { cn } from '@/lib/shared/utils'
import { BrandSourceLine, EditInCustomiseLabel } from './branding-step-action'
import { LaunchStepAction } from './launch-step-action'
import { LaunchTaskLabel, launchTaskMessage } from './launch-task-label'
import { FirstWinShareAction } from './goal-actions'
import { useStepDoneEvents } from './use-step-done-events'

/** The open step's heading: where focus goes when the card changes under it. */
export const LAUNCH_CARD_HEADING_ID = 'launch-plan-step'

export const LAUNCH_TAB_LABEL: Record<LaunchTabId, MessageDescriptor> = {
  workspace: { id: 'onboarding.tabs.workspace', defaultMessage: 'Workspace' },
  feedback: { id: 'onboarding.tabs.feedback', defaultMessage: 'Feedback' },
  support: { id: 'onboarding.tabs.support', defaultMessage: 'Support' },
  helpCenter: { id: 'onboarding.tabs.helpCenter', defaultMessage: 'Help center' },
  status: { id: 'onboarding.tabs.status', defaultMessage: 'Status' },
}

/** The live row's page, by tab: its public address and what the link says. */
function livePage(
  tab: LaunchTab,
  status: LaunchStatus,
  baseUrl: string | undefined
): { href: string; external: boolean; label: MessageDescriptor } | null {
  if (tab.id === 'workspace') {
    return {
      href: '/admin/settings/general',
      external: false,
      label: { id: 'onboarding.tabs.openSettings', defaultMessage: 'Open settings' },
    }
  }
  if (tab.id === 'support') {
    return {
      href: '/admin/settings/widget/install',
      external: false,
      label: { id: 'onboarding.tabs.messengerSettings', defaultMessage: 'Messenger settings' },
    }
  }
  if (!baseUrl) return null
  const at = (path: string) => new URL(path, baseUrl).toString()
  if (tab.id === 'helpCenter') {
    return {
      href: at('/hc'),
      external: true,
      label: { id: 'onboarding.home.viewHelpCenter', defaultMessage: 'View help center' },
    }
  }
  if (tab.id === 'status') {
    return {
      href: at('/status'),
      external: true,
      label: { id: 'onboarding.home.viewStatusPage', defaultMessage: 'View status page' },
    }
  }
  return {
    href: at(status.publicBoardPath ?? '/'),
    external: true,
    label: { id: 'onboarding.home.viewBoard', defaultMessage: 'View board' },
  }
}

/** The tab's goal for who-can-see-it: the live page's real access control. */
function visibilityGoal(tab: LaunchTab, status: LaunchStatus): LaunchPathGoal | null {
  if (tab.id === 'feedback') return status.feedbackPrivate ? 'private' : 'feedback'
  if (tab.id === 'helpCenter' || tab.id === 'status') return tab.id
  return null
}

/** Which day of the launch window it is, 1-based, or null outside one. */
function launchDay(status: LaunchStatus, now = Date.now()): number | null {
  const start = status.launchWindow ? Date.parse(status.launchWindow.startsAt) : NaN
  if (Number.isNaN(start)) return null
  return Math.min(LAUNCH_WINDOW_DAYS, Math.max(1, Math.floor((now - start) / 86_400_000) + 1))
}

type RowState = 'done' | 'skipped' | 'open'

function rowState(task: LaunchTask): RowState {
  if (task.isCompleted || task.isReady) return 'done'
  if (task.isSkipped) return 'skipped'
  return 'open'
}

/**
 * The launch plan in one card: a tab for the workspace and one for each
 * module that is on, each ending in that module's first customer. A tab's
 * steps open like an accordion, one at a time, the next one open to start
 * with: an open step offers its action and Skip, a done one where to change
 * it, a skipped one its action and a way back into the plan. Home and the
 * Launch plan page show this same card.
 */
export function LaunchPlanCard({
  status,
  pending,
  onCreateBoard,
  onSkip,
  firstWinAction,
  headingLevel = 2,
  title = true,
  className,
}: {
  status: LaunchStatus
  pending: boolean
  onCreateBoard: () => void
  /** Skip a step, or bring a skipped one back. */
  onSkip: (taskId: string, skipped: boolean) => void
  /** Overrides the share action of the first-customer step that waits. */
  firstWinAction?: (tab: LaunchTab) => ReactNode
  headingLevel?: 2 | 3
  /** Name the card; off where the page around it already says Launch plan. */
  title?: boolean
  className?: string
}) {
  const intl = useIntl()
  const plan = launchTabs(status)
  useStepDoneEvents(plan)
  const [chosenTab, setChosenTab] = useState<LaunchTabId | null>(null)
  // A tab chosen by hand stays open while it exists; a module turned off takes it away.
  const tabId = plan.tabs.some((tab) => tab.id === chosenTab) ? chosenTab! : plan.openTab
  const day = launchDay(status)
  const Heading = headingLevel === 2 ? 'h2' : 'h3'

  return (
    <section
      lang={intl.locale}
      aria-labelledby="launch-plan-card-title"
      data-home-card="plan"
      data-testid="launch-plan-card"
      className={cn(
        'rounded-panel border border-border bg-card [--ring:var(--muted-foreground)]',
        className
      )}
    >
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 px-5 pt-4">
        <Heading
          id="launch-plan-card-title"
          className={cn('text-[15px] font-semibold', !title && 'sr-only')}
        >
          <FormattedMessage id="onboarding.launch.name" defaultMessage="Launch plan" />
        </Heading>
        <p className="text-xs text-muted-foreground" data-testid="launch-plan-count">
          {day ? (
            <FormattedMessage
              id="onboarding.tabs.summaryDay"
              defaultMessage="{done} of {total} done · day {day} of {days}"
              values={{ done: plan.done, total: plan.total, day, days: LAUNCH_WINDOW_DAYS }}
            />
          ) : (
            <FormattedMessage
              id="onboarding.tabs.summary"
              defaultMessage="{done} of {total} done"
              values={{ done: plan.done, total: plan.total }}
            />
          )}
        </p>
      </div>
      <Tabs
        variant="line"
        value={tabId}
        onValueChange={(value) => setChosenTab(value as LaunchTabId)}
        className="mt-1 gap-0"
      >
        <TabsList className="overflow-x-auto px-3 [scrollbar-width:none]">
          {plan.tabs.map((tab) => (
            <TabsTrigger
              key={tab.id}
              value={tab.id}
              data-testid={`launch-tab-${tab.id}`}
              className="shrink-0 px-2"
            >
              <FormattedMessage {...LAUNCH_TAB_LABEL[tab.id]} />
              <TabMark tab={tab} />
            </TabsTrigger>
          ))}
        </TabsList>
        {plan.tabs.map((tab) => (
          <TabsContent key={tab.id} value={tab.id}>
            <TabSteps
              tab={tab}
              status={status}
              pending={pending}
              onCreateBoard={onCreateBoard}
              onSkip={(taskId, skipped) => {
                // Stay on this tab: a skip can settle it, and the plan would
                // otherwise move on before the person sees Skipped or Bring it back.
                setChosenTab(tab.id)
                onSkip(taskId, skipped)
              }}
              firstWinAction={firstWinAction?.(tab)}
            />
          </TabsContent>
        ))}
      </Tabs>
    </section>
  )
}

/** A tab's done count, or a tick once it is finished: its first customer, or every Workspace step. */
function TabMark({ tab }: { tab: LaunchTab }) {
  const intl = useIntl()
  if (tab.won || tab.settled) {
    return (
      <span
        className="text-emerald-600 dark:text-emerald-400"
        role="img"
        aria-label={intl.formatMessage({ id: 'onboarding.tabs.finished', defaultMessage: 'Done' })}
      >
        <CheckIcon className="size-3.5" />
      </span>
    )
  }
  return (
    <span
      className="rounded-full bg-muted px-1.5 text-[11px] font-medium tabular-nums text-muted-foreground"
      aria-label={intl.formatMessage(
        { id: 'onboarding.tabs.countLabel', defaultMessage: '{done} of {total} done' },
        { done: tab.done, total: tab.total }
      )}
    >
      {tab.done}/{tab.total}
    </span>
  )
}

function TabSteps({
  tab,
  status,
  pending,
  onCreateBoard,
  onSkip,
  firstWinAction,
}: {
  tab: LaunchTab
  status: LaunchStatus
  pending: boolean
  onCreateBoard: () => void
  onSkip: (taskId: string, skipped: boolean) => void
  firstWinAction?: ReactNode
}) {
  // undefined: the tab's next step; null: everything closed by hand.
  const [chosen, setChosen] = useState<string | null | undefined>(undefined)
  const openId = chosen === undefined ? (tab.next?.id ?? null) : chosen
  const toggle = (id: string) => setChosen(openId === id ? null : id)
  const canSkip = status.permissions?.settingsManage !== false

  return (
    <ol className="py-1.5" data-testid={`launch-steps-${tab.id}`}>
      {tab.live ? (
        <LiveRow
          tab={tab}
          status={status}
          open={openId === 'live'}
          onToggle={() => toggle('live')}
        />
      ) : null}
      {tab.steps.map((task) => (
        <StepRow
          key={task.id}
          task={task}
          status={status}
          open={openId === task.id}
          next={tab.next?.id === task.id}
          canSkip={canSkip}
          pending={pending}
          onToggle={() => toggle(task.id)}
          onCreateBoard={onCreateBoard}
          onSkip={(skipped) => {
            // Keep the row open: skipped, it shows Bring it back; restored, its action.
            setChosen(task.id)
            onSkip(task.id, skipped)
          }}
          firstWinAction={firstWinAction}
        />
      ))}
    </ol>
  )
}

function StepMark({ state, next }: { state: RowState; next?: boolean }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        'mt-2.5 flex size-5 shrink-0 items-center justify-center rounded-full border-[1.5px]',
        state === 'done'
          ? 'border-foreground bg-foreground text-background'
          : state === 'skipped'
            ? 'border-dashed border-muted-foreground/60'
            : next
              ? 'border-foreground'
              : 'border-muted-foreground/40'
      )}
    >
      {state === 'done' ? <CheckIcon className="size-3" /> : null}
    </span>
  )
}

/** A step's header: a button that opens it and closes the one open before. */
function RowHeader({
  open,
  controls,
  onToggle,
  muted,
  children,
}: {
  open: boolean
  controls: string
  onToggle: () => void
  muted: boolean
  children: ReactNode
}) {
  return (
    <button
      type="button"
      aria-expanded={open}
      aria-controls={controls}
      onClick={onToggle}
      data-slot="launch-step-header"
      className={cn(
        'group flex min-h-10 w-full flex-wrap items-center gap-x-2 gap-y-1 rounded-md text-start text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring',
        muted ? 'text-muted-foreground' : 'font-medium'
      )}
    >
      {children}
      <ChevronDownIcon
        aria-hidden="true"
        className={cn(
          'ms-auto size-4 shrink-0 text-muted-foreground motion-safe:transition-transform',
          open && 'rotate-180'
        )}
      />
    </button>
  )
}

function LiveRow({
  tab,
  status,
  open,
  onToggle,
}: {
  tab: LaunchTab
  status: LaunchStatus
  open: boolean
  onToggle: () => void
}) {
  const bodyId = useId()
  const baseUrl = useBaseUrl()
  const page = livePage(tab, status, baseUrl)
  const goal = visibilityGoal(tab, status)
  const visibility =
    goal && status.permissions?.settingsManage !== false ? launchVisibilityHref(goal, status) : null
  return (
    <li data-state="done" data-step="live" className="flex gap-3 px-5">
      <StepMark state="done" />
      <div className="min-w-0 flex-1 border-b border-border/60 pb-1">
        <RowHeader open={open} controls={bodyId} onToggle={onToggle} muted>
          <span className="min-w-0">
            <FormattedMessage {...tab.live!} />
          </span>
        </RowHeader>
        {open ? (
          <div id={bodyId} className="flex flex-wrap items-center gap-2 pb-3">
            {page ? (
              page.external ? (
                <Button asChild size="sm" variant="outline">
                  <a href={page.href} target="_blank" rel="noopener noreferrer">
                    <FormattedMessage {...page.label} /> <span aria-hidden="true">↗</span>
                  </a>
                </Button>
              ) : (
                <Button asChild size="sm" variant="outline">
                  <Link to={page.href}>
                    <FormattedMessage {...page.label} />
                  </Link>
                </Button>
              )
            ) : null}
            {visibility ? (
              <Button asChild size="sm" variant="ghost">
                <a href={visibility}>
                  <FormattedMessage
                    id="onboarding.launch.visibility"
                    defaultMessage="Who can see it"
                  />
                </a>
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>
    </li>
  )
}

function StepRow({
  task,
  status,
  open,
  next,
  canSkip,
  pending,
  onToggle,
  onCreateBoard,
  onSkip,
  firstWinAction,
}: {
  task: LaunchTask
  status: LaunchStatus
  open: boolean
  next: boolean
  canSkip: boolean
  pending: boolean
  onToggle: () => void
  onCreateBoard: () => void
  onSkip: (skipped: boolean) => void
  firstWinAction?: ReactNode
}) {
  const intl = useIntl()
  const bodyId = useId()
  const state = rowState(task)
  const win = task.classification === 'first_win'
  const blocked = state === 'open' && task.availability === 'blocked'
  const why = launchTaskWhy(task)
  const doneLink = launchTaskDoneLink(task)
  const label = intl.formatMessage(launchTaskMessage(task))

  let body: ReactNode = null
  if (state === 'done') {
    body =
      task.id === BRAND_STEP_ID ? (
        <>
          <p className="text-sm text-muted-foreground">
            <BrandSourceLine importedFrom={status.brandImportedFrom} />
          </p>
          {task.href ? (
            <div className="flex flex-wrap items-center gap-2">
              <Button asChild size="sm" variant="outline">
                <Link to={task.href}>
                  <EditInCustomiseLabel />
                </Link>
              </Button>
            </div>
          ) : null}
        </>
      ) : (
        <>
          <p className="text-sm text-muted-foreground">
            {win ? (
              <FormattedMessage
                id="onboarding.tabs.wonBody"
                defaultMessage="Done. Your first one is in."
              />
            ) : task.isReady ? (
              <FormattedMessage
                id="onboarding.tabs.readyBody"
                defaultMessage="Setup did this for you."
              />
            ) : (
              <FormattedMessage id="onboarding.tabs.doneBody" defaultMessage="Done." />
            )}
          </p>
          {doneLink && task.href ? (
            <div className="flex flex-wrap items-center gap-2">
              <Button asChild size="sm" variant="outline">
                <Link to={task.href} search={task.search as never}>
                  <FormattedMessage {...doneLink} />
                </Link>
              </Button>
            </div>
          ) : null}
        </>
      )
  } else if (state === 'skipped') {
    body = (
      <>
        <p className="text-sm text-muted-foreground">
          <FormattedMessage
            id="onboarding.tabs.skippedBody"
            defaultMessage="Skipped. You can still do it, or bring it back into the plan."
          />
        </p>
        <div className="flex flex-wrap items-center gap-2">
          {canSkip ? (
            <Button
              size="sm"
              variant="outline"
              disabled={pending}
              onClick={() => onSkip(false)}
              aria-label={intl.formatMessage(
                { id: 'onboarding.tabs.bringBackTask', defaultMessage: 'Bring back {task}' },
                { task: label }
              )}
            >
              <FormattedMessage id="onboarding.tabs.bringBack" defaultMessage="Bring it back" />
            </Button>
          ) : null}
        </div>
      </>
    )
  } else {
    body = (
      <>
        {why ? (
          <p className="text-sm text-muted-foreground">
            <FormattedMessage {...why} />
          </p>
        ) : null}
        {blocked && task.blocked?.kind === 'permission' ? (
          <p className="text-sm text-muted-foreground">
            <FormattedMessage
              id="onboarding.launch.adminNeeded"
              defaultMessage="Ask a workspace admin to complete this step."
            />
          </p>
        ) : null}
        <div className="flex flex-wrap items-center gap-2">
          <LaunchStepAction
            task={task}
            status={status}
            primary
            pending={pending}
            onCreateBoard={onCreateBoard}
            firstWinAction={
              firstWinAction ?? (
                <FirstWinShareAction status={status} variant={task.variant} primary />
              )
            }
          />
          {!win && !blocked && canSkip ? (
            <Button
              variant="ghost"
              size="sm"
              disabled={pending}
              onClick={() => onSkip(true)}
              aria-label={intl.formatMessage(
                { id: 'onboarding.launch.skipTask', defaultMessage: 'Skip {task}' },
                { task: label }
              )}
            >
              <FormattedMessage id="onboarding.launch.skip" defaultMessage="Skip" />
            </Button>
          ) : null}
        </div>
      </>
    )
  }

  return (
    <li
      data-state={state === 'open' && next ? 'current' : state}
      data-step={task.id}
      className={cn('flex gap-3 px-5', open && state === 'open' && 'bg-muted/40')}
    >
      <StepMark state={state} next={next} />
      <div className="min-w-0 flex-1 border-b border-border/60 pb-1">
        <RowHeader open={open} controls={bodyId} onToggle={onToggle} muted={state !== 'open'}>
          <span
            id={open ? LAUNCH_CARD_HEADING_ID : undefined}
            tabIndex={open ? -1 : undefined}
            data-slot="path-step"
            className="min-w-0 outline-none"
          >
            <LaunchTaskLabel task={task} />
          </span>
          {state === 'skipped' ? (
            <span className="rounded-full border border-dashed border-border px-1.5 text-[11px] text-muted-foreground">
              <FormattedMessage id="onboarding.launch.skipped" defaultMessage="Skipped" />
            </span>
          ) : null}
        </RowHeader>
        {open ? (
          <div id={bodyId} className="space-y-2.5 pb-3" data-testid={`launch-step-body-${task.id}`}>
            {body}
          </div>
        ) : null}
      </div>
    </li>
  )
}

/** What to say when the open tab moves to its next step: the one just done, then the next. */
export function stepAnnouncement(
  intl: IntlShape,
  previous: LaunchTask | null,
  next: LaunchTask,
  steps: readonly LaunchTask[]
): string {
  const nextLabel = intl.formatMessage(launchTaskMessage(next))
  const before = previous ? steps.find((task) => task.id === previous.id) : undefined
  if (before && before.id !== next.id && (before.isCompleted || before.isReady)) {
    return intl.formatMessage(
      { id: 'onboarding.home.announce.stepDone', defaultMessage: '{done} done. Next: {next}' },
      { done: intl.formatMessage(launchTaskMessage(before)), next: nextLabel }
    )
  }
  return intl.formatMessage(
    { id: 'onboarding.home.announce.next', defaultMessage: 'Next: {next}' },
    { next: nextLabel }
  )
}
