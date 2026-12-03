import {
  FormattedMessage,
  defineMessages,
  useIntl,
  type IntlShape,
  type MessageDescriptor,
} from 'react-intl'
import { useState, type ReactNode } from 'react'
import { CheckIcon, ChevronRightIcon } from '@heroicons/react/24/solid'
import type { BillingCatalogue } from '@/lib/server/control-plane/client'
import type { PlanLimitsPage } from '@/lib/server/domains/plan-limits/plan-limits.page'
import { PERMISSIONS, type PermissionKey } from '@/lib/shared/permissions'
import { DOMAINS_PAGE_PERMISSIONS } from '@/lib/shared/domains-permissions'
import { checkoutPath, isPaidPlanId } from '@/lib/shared/billing/checkout-path'
import {
  isPlanLimitsOver,
  keepEverythingPlan,
  planLimitsDateOptions,
  planLimitsShownDay,
} from '@/lib/shared/billing/plan-limits-copy'
import {
  capConsequenceText,
  featureConsequenceText,
  featureName,
  infoRowNoteText,
  keepEverythingText,
} from '@/components/admin/settings/billing/billing-words'
import { daysUntil } from '@/lib/shared/billing/trial-state'
import type { PlanCapKey } from '@/lib/shared/billing/plan-downgrade'
import { Button } from '@/components/ui/button'
import { Progress } from '@/components/ui/progress'
import { useLocalDateFormatter } from '@/components/ui/local-date'
import {
  DEADLINE_FORMAT,
  INLINE_DATE_FORMAT,
} from '@/components/admin/plan-limits/plan-limits-dates'
import { INLINE_LINK } from '@/components/admin/settings/inline-link'
import { PlanLimitIssues, type PlanLimitRow } from './plan-limit-issues'
import {
  PlanLimitsChooserDialog,
  chooserAvailable,
  type PlanLimitsChooserKind,
} from './plan-limits-choosers'

/** The chooser for each cap that has one. */
const CHOOSER_FOR: Partial<Record<PlanCapKey, PlanLimitsChooserKind>> = {
  maxBoards: 'board',
  maxTeamSeats: 'seats',
  maxStatusComponents: 'statusComponents',
  maxSendingDomains: 'sendingDomains',
}

const CHOOSER_LABEL = defineMessages({
  board: {
    id: 'admin.settings.workspace.planLimitsView.chooseBoard',
    defaultMessage: 'Choose which board stays open',
  },
  seats: {
    id: 'admin.settings.workspace.planLimitsView.chooseSeats',
    defaultMessage: 'Choose who keeps a seat',
  },
  statusComponents: {
    id: 'admin.settings.workspace.planLimitsView.chooseComponents',
    defaultMessage: 'Choose what shows on your status page',
  },
  sendingDomains: {
    id: 'admin.settings.workspace.planLimitsView.chooseDomains',
    defaultMessage: 'Choose which domain keeps sending',
  },
})

/** The page that fixes each cap, and who may open it. */
const MANAGE: Partial<
  Record<PlanCapKey, { label: MessageDescriptor; anyOf: readonly PermissionKey[] }>
> = {
  maxBoards: {
    label: {
      id: 'admin.settings.workspace.planLimitsView.manageBoards',
      defaultMessage: 'Manage boards',
    },
    anyOf: [PERMISSIONS.BOARD_MANAGE],
  },
  maxTeamSeats: {
    label: {
      id: 'admin.settings.workspace.planLimitsView.manageMembers',
      defaultMessage: 'Manage members',
    },
    anyOf: [PERMISSIONS.MEMBER_MANAGE],
  },
  maxStatusComponents: {
    label: {
      id: 'admin.settings.workspace.planLimitsView.manageStatusPage',
      defaultMessage: 'Manage status page',
    },
    anyOf: [PERMISSIONS.STATUS_PAGE_MANAGE],
  },
  maxCustomRoles: {
    label: {
      id: 'admin.settings.workspace.planLimitsView.manageRoles',
      defaultMessage: 'Manage roles',
    },
    anyOf: [PERMISSIONS.ROLE_MANAGE],
  },
  maxSendingDomains: {
    label: {
      id: 'admin.settings.workspace.planLimitsView.manageDomains',
      defaultMessage: 'Manage domains',
    },
    anyOf: DOMAINS_PAGE_PERMISSIONS,
  },
  maxHelpCenterLocales: {
    label: {
      id: 'admin.settings.workspace.planLimitsView.manageLanguages',
      defaultMessage: 'Manage languages',
    },
    anyOf: [PERMISSIONS.HELP_CENTER_MANAGE],
  },
  maxStatusMonitors: {
    label: {
      id: 'admin.settings.workspace.planLimitsView.manageMonitors',
      defaultMessage: 'Manage monitors',
    },
    anyOf: [PERMISSIONS.STATUS_PAGE_MANAGE],
  },
}

/** What is never taken away by a lower plan. */
const KEEPS_WORKING = defineMessages({
  posts: {
    id: 'admin.settings.workspace.planLimitsView.keepsPosts',
    defaultMessage: 'All posts, votes and comments',
  },
  inbound: {
    id: 'admin.settings.workspace.planLimitsView.keepsInbound',
    defaultMessage: 'Inbound email',
  },
  subscribers: {
    id: 'admin.settings.workspace.planLimitsView.keepsSubscribers',
    defaultMessage: 'Status subscribers',
  },
  drafts: {
    id: 'admin.settings.workspace.planLimitsView.keepsDrafts',
    defaultMessage: 'Copilot drafts',
  },
})

/**
 * The Plan limits page: the deadline, every cap over the plan with its fixes,
 * what pauses, what keeps working, and the plan that keeps everything.
 */
export function PlanLimitsView(props: {
  limits: PlanLimitsPage
  permissions: ReadonlySet<PermissionKey>
  catalogue: BillingCatalogue | null
}) {
  const { limits } = props
  const intl = useIntl()
  const format = useLocalDateFormatter()
  const [chooser, setChooser] = useState<PlanLimitsChooserKind | null>(null)

  if (!isPlanLimitsOver(limits) || !limits.graceEndsAt) {
    return (
      <p className="text-[13px] text-muted-foreground">
        {limits.planName
          ? intl.formatMessage(
              {
                id: 'admin.settings.workspace.planLimitsView.fitsPlan',
                defaultMessage: 'Your workspace fits the {plan} plan.',
              },
              { plan: limits.planName }
            )
          : intl.formatMessage({
              id: 'admin.settings.workspace.planLimitsView.fitsItsPlan',
              defaultMessage: 'Your workspace fits its plan.',
            })}
      </p>
    )
  }

  const grace = limits.phase === 'grace'
  const plan = limits.planName
  const tense = limits.phase
  const day = planLimitsShownDay(limits)
  const date = format(day, planLimitsDateOptions(day, DEADLINE_FORMAT))
  const shortDate = format(day, planLimitsDateOptions(day, INLINE_DATE_FORMAT))

  const can = (anyOf: readonly PermissionKey[]) => anyOf.some((p) => props.permissions.has(p))
  const issueRows: PlanLimitRow[] = limits.issues.map((issue) => {
    const choose = CHOOSER_FOR[issue.key]
    const manage = MANAGE[issue.key]
    const actions: ReactNode[] = []
    if (choose && chooserAvailable(choose, limits)) {
      actions.push(
        <Button
          key="choose"
          size="sm"
          variant="outline"
          type="button"
          onClick={() => setChooser(choose)}
        >
          {intl.formatMessage(CHOOSER_LABEL[choose])}
        </Button>
      )
    }
    if (manage && can(manage.anyOf)) {
      actions.push(
        <Button key="manage" size="sm" variant="ghost" asChild>
          <a href={issue.href}>{intl.formatMessage(manage.label)}</a>
        </Button>
      )
    }
    return {
      key: issue.key,
      used: issue.used,
      cap: issue.cap,
      status: 'over',
      note: capConsequenceText(intl, issue.key, issue.used - issue.cap, tense, shortDate, plan),
      actions: actions.length > 0 ? actions : undefined,
    }
  })
  const fixedRows: PlanLimitRow[] = limits.fixedIssues.map((row) => ({ ...row, status: 'fixed' }))
  const infoRows: PlanLimitRow[] = limits.infoRows.map((row) => ({
    key: row.key,
    used: row.used,
    cap: row.cap,
    status: 'info',
    note: infoRowNoteText(intl, row),
  }))
  const total = issueRows.length + fixedRows.length
  const target = keepEverythingPlan(limits)
  const targetName = target ? planName(target, props.catalogue) : null
  const canChoose = limits.canManageBilling && target !== null && isPaidPlanId(target)

  return (
    <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_17rem]">
      <div className="min-w-0 space-y-8">
        <section
          data-settings-card=""
          data-plan-limits-deadline={tense}
          className="space-y-3 rounded-xl border bg-card px-5 py-4"
        >
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="text-base font-semibold">
              {grace
                ? intl.formatMessage(
                    {
                      id: 'admin.settings.workspace.planLimitsView.fixBy',
                      defaultMessage: 'Fix by {date}',
                    },
                    { date }
                  )
                : intl.formatMessage(
                    {
                      id: 'admin.settings.workspace.planLimitsView.pausedSince',
                      defaultMessage: 'Paused since {date}',
                    },
                    { date }
                  )}
            </h2>
            {grace ? (
              <span className="text-[12px] text-muted-foreground">
                {daysLeftLabel(intl, daysUntil(limits.graceEndsAt))}
              </span>
            ) : null}
          </div>
          {total > 0 ? (
            <div className="space-y-1.5">
              {/* The bar shows progress, so it waits for the first fix rather
                  than starting as an empty grey track. */}
              {fixedRows.length > 0 ? (
                <Progress
                  className="h-1.5"
                  value={fixedRows.length}
                  max={total}
                  aria-label={intl.formatMessage(
                    {
                      id: 'admin.settings.workspace.planLimitsView.fixedOf',
                      defaultMessage: '{fixed} of {total} fixed',
                    },
                    { fixed: fixedRows.length, total }
                  )}
                />
              ) : null}
              <p className="text-[12px] text-muted-foreground">
                <FormattedMessage
                  id="admin.settings.workspace.planLimitsView.fixedOf"
                  defaultMessage={'{fixed} of {total} fixed'}
                  values={{ fixed: fixedRows.length, total }}
                />
              </p>
            </div>
          ) : null}
          <p className="text-[13px] text-muted-foreground">
            {grace
              ? intl.formatMessage({
                  id: 'admin.settings.workspace.planLimitsView.untilThen',
                  defaultMessage:
                    'Until then everything keeps working. After that, what is over becomes read-only, hidden or paused. Nothing is deleted. It comes back when you upgrade.',
                })
              : intl.formatMessage({
                  id: 'admin.settings.workspace.planLimitsView.whatIsOver',
                  defaultMessage:
                    'What is over is read-only, hidden or paused. Nothing is deleted. It comes back when you upgrade.',
                })}
          </p>
          {/* On a phone the plan aside sits at the bottom, so the way out is here too. */}
          {canChoose && target && isPaidPlanId(target) ? (
            <Button size="sm" variant="outline" className="lg:hidden" asChild>
              <a href={checkoutPath({ plan: target })}>
                <FormattedMessage
                  id="admin.settings.workspace.planLimitsView.upgradeTo"
                  defaultMessage={'Upgrade to {plan}'}
                  values={{ plan: targetName }}
                />
              </a>
            </Button>
          ) : null}
        </section>

        {total > 0 || infoRows.length > 0 ? (
          <section className="space-y-3">
            <h2 className="text-base font-semibold">
              <FormattedMessage
                id="admin.settings.workspace.planLimitsView.overYourLimits"
                defaultMessage="Over your limits"
              />
            </h2>
            <PlanLimitIssues rows={[...issueRows, ...fixedRows, ...infoRows]} />
          </section>
        ) : null}

        {limits.featureIssues.length > 0 ? (
          <section className="space-y-3">
            <h2 className="text-base font-semibold">
              {grace
                ? intl.formatMessage(
                    {
                      id: 'admin.settings.workspace.planLimitsView.pausesAfter',
                      defaultMessage: 'Pauses after {date}',
                    },
                    { date: shortDate }
                  )
                : intl.formatMessage({
                    id: 'admin.settings.workspace.planLimitsView.paused',
                    defaultMessage: 'Paused',
                  })}
            </h2>
            {/* Whole-row links, as in the settings lists. */}
            <ul className="divide-y divide-border/50 overflow-hidden rounded-xl border bg-card">
              {limits.featureIssues.map((feature) => {
                const text = (
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-medium">
                      {featureName(intl, feature.key, feature.label)}
                    </span>
                    <span className="block text-[13px] text-muted-foreground">
                      {featureConsequenceText(intl, feature.key, feature.count, tense, plan)}
                    </span>
                  </span>
                )
                return (
                  <li key={feature.key} data-plan-limit-feature={feature.key}>
                    {feature.href ? (
                      <a
                        href={feature.href}
                        className="flex items-center gap-3 px-4 py-3 transition-colors hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-muted-foreground sm:px-5"
                      >
                        {text}
                        <ChevronRightIcon
                          aria-hidden
                          className="rtl:-scale-x-100 size-4 shrink-0 text-muted-foreground/70"
                        />
                      </a>
                    ) : (
                      <div className="flex items-center gap-3 px-4 py-3 sm:px-5">{text}</div>
                    )}
                  </li>
                )
              })}
            </ul>
          </section>
        ) : null}

        <section className="space-y-3">
          <h2 className="text-base font-semibold">
            <FormattedMessage
              id="admin.settings.workspace.planLimitsView.notAffected"
              defaultMessage="Not affected"
            />
          </h2>
          <ul data-plan-limits-keeps="" className="grid gap-x-6 gap-y-2 sm:grid-cols-2">
            {Object.values(KEEPS_WORKING).map((item) => (
              <li
                key={item.id}
                className="flex items-center gap-2 text-[13px] text-muted-foreground"
              >
                <CheckIcon aria-hidden className="size-3.5 shrink-0 text-success" />
                {intl.formatMessage(item)}
              </li>
            ))}
          </ul>
        </section>
      </div>

      <KeepEverything
        target={target}
        lines={target ? keepEverythingText(intl, limits, target) : []}
        fromPlan={limits.fromPlan}
        canManageBilling={limits.canManageBilling}
        catalogue={props.catalogue}
      />

      {chooser ? (
        <PlanLimitsChooserDialog
          kind={chooser}
          limits={limits}
          date={shortDate}
          open
          onOpenChange={(open) => {
            if (!open) setChooser(null)
          }}
        />
      ) : null}
    </div>
  )
}

function planName(id: string, catalogue: BillingCatalogue | null): string {
  const entry = catalogue?.plans.find((plan) => plan.id === id)
  return entry?.name ?? id.charAt(0).toUpperCase() + id.slice(1)
}

function daysLeftLabel(intl: IntlShape, days: number | null): string {
  if (days === null) return ''
  if (days === 0) {
    return intl.formatMessage({
      id: 'admin.settings.workspace.planLimitsView.lastDay',
      defaultMessage: 'Last day',
    })
  }
  return intl.formatMessage(
    {
      id: 'admin.settings.workspace.planLimitsView.daysLeft',
      defaultMessage: '{days, plural, one {# day left} other {# days left}}',
    },
    { days }
  )
}

function KeepEverything(props: {
  target: string | null
  /** What the plan keeps of this page, from its rows. */
  lines: string[]
  fromPlan: string | null
  canManageBilling: boolean
  catalogue: BillingCatalogue | null
}) {
  const intl = useIntl()
  if (!props.target) return null
  const name = planName(props.target, props.catalogue)
  return (
    <aside
      data-settings-card=""
      data-plan-limits-keep={props.target}
      className="h-fit space-y-3 self-start rounded-xl border bg-card px-5 py-4 lg:sticky lg:top-4"
    >
      <div>
        <p className="text-[11px] font-medium text-muted-foreground">
          <FormattedMessage
            id="admin.settings.workspace.planLimitsView.keepEverything"
            defaultMessage="Keep everything"
          />
        </p>
        <h2 className="mt-1 text-base font-semibold">{name}</h2>
        <p className="mt-1 text-[13px] text-muted-foreground">
          {props.fromPlan === props.target
            ? intl.formatMessage({
                id: 'admin.settings.workspace.planLimitsView.planYouHad',
                defaultMessage: 'The plan you had. Everything above stays as it is.',
              })
            : intl.formatMessage({
                id: 'admin.settings.workspace.planLimitsView.staysAsItIs',
                defaultMessage: 'Everything above stays as it is.',
              })}
        </p>
      </div>
      {props.lines.length > 0 ? (
        <ul data-plan-limits-keep-lines="" className="space-y-1.5">
          {props.lines.map((line) => (
            <li key={line} className="flex gap-2 text-[13px]">
              <CheckIcon aria-hidden className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
              {line}
            </li>
          ))}
        </ul>
      ) : null}
      {props.canManageBilling ? (
        <div className="space-y-2">
          {isPaidPlanId(props.target) ? (
            <Button size="sm" className="w-full" asChild>
              <a href={checkoutPath({ plan: props.target })}>
                <FormattedMessage
                  id="admin.settings.workspace.planLimitsView.upgradeTo"
                  defaultMessage={'Upgrade to {plan}'}
                  values={{ plan: name }}
                />
              </a>
            </Button>
          ) : null}
          <a
            href="/admin/settings/billing"
            className={`${INLINE_LINK} block text-center text-[13px]`}
          >
            <FormattedMessage
              id="admin.settings.workspace.planLimitsView.comparePlans"
              defaultMessage="Compare plans"
            />
          </a>
        </div>
      ) : (
        <p className="text-[13px] text-muted-foreground">
          <FormattedMessage
            id="admin.settings.workspace.planLimitsView.askSomeoneWhoManages"
            defaultMessage="Ask someone who manages billing to upgrade."
          />
        </p>
      )}
    </aside>
  )
}
