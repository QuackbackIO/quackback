/**
 * One Not posted incident waiting on the team: what is down (by its Friendly
 * name), when it posts by itself, what visitors see now beside what they see
 * after Post, and the three ways to act. Post is one click and names who it
 * emails; Snooze names the new posting time.
 */
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useIntl } from 'react-intl'
import { toast } from 'sonner'
import { ArrowRightIcon, ClockIcon } from '@heroicons/react/24/outline'
import { Button } from '@/components/ui/button'
import { useLocalDateFormatter } from '@/components/ui/local-date'
import { statusKeys } from '@/lib/client/queries/status'
import {
  dismissStatusDowntimeFn,
  postStatusDowntimeFn,
  snoozeStatusDowntimeFn,
} from '@/lib/server/functions/status'
import { toastError, toastErrorLine } from '@/lib/client/error-notice'
import {
  COMPONENT_STATUS_COLORS,
  IMPACT_COLORS,
  type StatusComponentStatus,
} from '../status-admin-colors'
import {
  COMPONENT_STATUS_LABEL,
  HERO_HEADLINE,
  IMPACT_LABEL,
} from '@/components/portal/status/status-colors'
import { durationLabel } from '../monitors/monitor-labels'
import { suggestedSnooze, type OverviewDecision } from './overview-model'

type ActionResult = { ok: true } | { ok: false; message: string }

/** Post, Snooze and Not an outage. A refusal comes back as a value and is shown as is. */
function useDecisionAction<T>(run: (input: T) => Promise<ActionResult>, done: (input: T) => void) {
  const queryClient = useQueryClient()
  const intl = useIntl()
  return useMutation({
    mutationFn: run,
    onSuccess: (result, input) => {
      if (result.ok) done(input)
      else toastErrorLine(result.message)
    },
    onError: (error) =>
      toastError(
        error,
        intl.formatMessage({
          id: 'admin.status.overview.toast.failed',
          defaultMessage: "Couldn't do that",
        })
      ),
    onSettled: () => queryClient.invalidateQueries({ queryKey: statusKeys.all }),
  })
}

export function DecisionCard({
  decision,
  visitorStatus,
  serviceStatus,
  now,
}: {
  decision: OverviewDecision
  /** The headline status visitors see now. */
  visitorStatus: StatusComponentStatus
  /** What the public page shows for this service now. */
  serviceStatus: StatusComponentStatus
  now: number
}) {
  const intl = useIntl()
  const formatDate = useLocalDateFormatter()
  const time = (d: Date | string) => formatDate(d, { hour: '2-digit', minute: '2-digit' })
  const startedAt = new Date(decision.startedAt)
  // Visitors read times in UTC.
  const utcTime = formatDate(startedAt, { hour: '2-digit', minute: '2-digit', timeZone: 'UTC' })
  const deadline = decision.postAt ? new Date(decision.postAt).getTime() : null
  const snoozeUntil = suggestedSnooze(new Date(now))
  const { preview } = decision

  const post = useDecisionAction(
    () => postStatusDowntimeFn({ data: { id: decision.downtimeId, notifySubscribers: true } }),
    () =>
      toast.success(
        intl.formatMessage({
          id: 'admin.status.overview.toast.posted',
          defaultMessage: 'Posted to the status page',
        })
      )
  )
  const snooze = useDecisionAction(
    (until: Date) => snoozeStatusDowntimeFn({ data: { id: decision.downtimeId, until } }),
    (until) =>
      toast.success(
        intl.formatMessage(
          {
            id: 'admin.status.overview.toast.snoozed',
            defaultMessage: 'Posts at {time} if still down',
          },
          { time: time(until) }
        )
      )
  )
  const dismiss = useDecisionAction(
    () => dismissStatusDowntimeFn({ data: { id: decision.downtimeId } }),
    () =>
      toast.success(
        intl.formatMessage({
          id: 'admin.status.overview.toast.dismissed',
          defaultMessage: 'Marked as not an outage',
        })
      )
  )
  const busy = post.isPending || snooze.isPending || dismiss.isPending
  const visitorHex = COMPONENT_STATUS_COLORS[visitorStatus]

  return (
    <section
      data-decision-card=""
      className="rounded-xl border border-border/50 bg-card shadow-sm overflow-hidden"
    >
      <div className="flex flex-wrap items-start gap-3 px-4 pt-3.5 pb-3">
        <div className="min-w-0 flex-1">
          <p className="text-xs font-medium text-muted-foreground">
            {intl.formatMessage({
              id: 'admin.status.overview.needsDecision',
              defaultMessage: 'Needs a decision',
            })}
          </p>
          <h2 className="mt-0.5 flex items-center gap-2 text-base font-semibold">
            <span
              className="h-2.5 w-2.5 shrink-0 rounded-full"
              style={{ backgroundColor: COMPONENT_STATUS_COLORS.major_outage }}
            />
            {intl.formatMessage(
              { id: 'admin.status.overview.isDown', defaultMessage: '{name} is down' },
              { name: decision.name }
            )}
          </h2>
          <p className="mt-0.5 text-sm text-muted-foreground">
            {[
              intl.formatMessage(
                {
                  id: 'admin.status.overview.downFor',
                  defaultMessage: 'Down {duration}, since {time}',
                },
                {
                  duration: durationLabel(intl, Math.max(0, now - startedAt.getTime())),
                  time: time(startedAt),
                }
              ),
              decision.rootCause,
              intl.formatMessage({
                id: 'admin.status.overview.notPosted',
                defaultMessage: 'Not posted',
              }),
            ]
              .filter(Boolean)
              .join(' · ')}
          </p>
        </div>
        {deadline !== null && (
          <p className="flex items-center gap-1.5 rounded-lg border border-warning/30 bg-warning/10 px-2.5 py-1.5 text-xs font-medium text-warning">
            <ClockIcon className="h-4 w-4 shrink-0" />
            {intl.formatMessage(
              {
                id: 'admin.status.monitors.incident.deadline',
                defaultMessage: 'Posts in {duration}, at {time}, unless someone acts.',
              },
              {
                duration: durationLabel(intl, Math.max(0, deadline - now)),
                time: time(new Date(deadline)),
              }
            )}
          </p>
        )}
      </div>

      <div className="grid grid-cols-1 gap-2 px-4 pb-4 md:grid-cols-[minmax(0,0.8fr)_auto_minmax(0,1.2fr)] md:items-start">
        <div className="min-w-0">
          <p className="mb-1.5 text-xs font-medium text-muted-foreground">
            {intl.formatMessage({
              id: 'admin.status.overview.visitorsSee',
              defaultMessage: 'Visitors currently see',
            })}
          </p>
          <div
            data-visitors-see=""
            className="rounded-lg border px-3 py-2.5"
            style={{ borderColor: `${visitorHex}4d`, backgroundColor: `${visitorHex}12` }}
          >
            <p className="flex items-center gap-2 text-sm font-semibold">
              <span
                className="h-2 w-2 shrink-0 rounded-full"
                style={{ backgroundColor: visitorHex }}
              />
              {intl.formatMessage(HERO_HEADLINE[visitorStatus])}
            </p>
            <p className="mt-1 text-xs text-muted-foreground">
              {intl.formatMessage(
                {
                  id: 'admin.status.overview.stillShows',
                  defaultMessage: '{service} shows {status} until you post.',
                },
                {
                  service: preview.serviceName,
                  status: intl.formatMessage(COMPONENT_STATUS_LABEL[serviceStatus]),
                }
              )}
            </p>
          </div>
        </div>
        <ArrowRightIcon
          className="hidden h-4 w-4 self-center text-muted-foreground/60 md:block md:mt-6"
          aria-hidden="true"
        />
        <div className="min-w-0">
          <p className="mb-1.5 text-xs font-medium text-muted-foreground">
            {intl.formatMessage({
              id: 'admin.status.overview.afterPost',
              defaultMessage: 'After Post',
            })}
          </p>
          <div data-after-post="" className="rounded-lg border border-border px-3 py-2.5">
            <p className="text-sm font-semibold">{preview.title}</p>
            <p className="mt-1 text-xs leading-relaxed text-muted-foreground line-clamp-3">
              {preview.body}
            </p>
            <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              <span
                className="inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 font-medium"
                style={{
                  color: IMPACT_COLORS[preview.impact],
                  backgroundColor: `${IMPACT_COLORS[preview.impact]}14`,
                }}
              >
                <span
                  className="h-1.5 w-1.5 rounded-full"
                  style={{ backgroundColor: IMPACT_COLORS[preview.impact] }}
                />
                {intl.formatMessage(IMPACT_LABEL[preview.impact])}
              </span>
              <span>
                {preview.reopens
                  ? intl.formatMessage(
                      {
                        id: 'admin.status.overview.reopensSince',
                        defaultMessage: '{service} · reopens the incident · since {time} UTC',
                      },
                      { service: preview.serviceName, time: utcTime }
                    )
                  : intl.formatMessage(
                      {
                        id: 'admin.status.overview.serviceSince',
                        defaultMessage: '{service} · since {time} UTC',
                      },
                      { service: preview.serviceName, time: utcTime }
                    )}
              </span>
            </div>
          </div>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2 border-t border-border/40 bg-muted/30 px-4 py-2.5">
        <Button size="sm" disabled={busy} onClick={() => post.mutate(undefined)}>
          {decision.recipients > 0
            ? intl.formatMessage(
                {
                  id: 'admin.status.overview.postAndEmail',
                  defaultMessage: 'Post and email {count, number}',
                },
                { count: decision.recipients }
              )
            : intl.formatMessage({ id: 'admin.status.overview.post', defaultMessage: 'Post' })}
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={() => snooze.mutate(snoozeUntil)}
        >
          {intl.formatMessage(
            { id: 'admin.status.overview.snoozeUntil', defaultMessage: 'Snooze until {time}' },
            { time: time(snoozeUntil) }
          )}
        </Button>
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => dismiss.mutate(undefined)}>
          {intl.formatMessage({
            id: 'admin.status.overview.notAnOutage',
            defaultMessage: 'Not an outage',
          })}
        </Button>
      </div>
    </section>
  )
}
