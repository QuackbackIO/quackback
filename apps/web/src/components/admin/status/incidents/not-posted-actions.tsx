/**
 * The three things a person can do to an ongoing Not posted incident: Post
 * (one click, no confirm, no undo; the label names who gets emailed), Snooze
 * until a time (a suggestion about 30 minutes ahead, or a picked time; not
 * offered for one that does not post by itself), and Not an outage (with
 * Undo in the toast). A refusal from the server shows inline under the
 * buttons, with the time when it already posted.
 *
 * Also the actions on one that is over: Post as past incident, or Undo
 * dismissal for one dismissed as Not an outage.
 */
import { useState } from 'react'
import { useIntl } from 'react-intl'
import { toast } from 'sonner'
import { ChevronDownIcon } from '@heroicons/react/24/outline'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { useLocalDateFormatter } from '@/components/ui/local-date'
import { cn } from '@/lib/shared/utils'
import { canSnoozeHold } from '@/lib/shared/status-monitor-alert'
import { toastError } from '@/lib/client/error-notice'
import {
  useStatusDowntimeAction,
  type StatusDowntimeAction,
  type StatusDowntimeActionResult,
} from '@/lib/client/mutations/status'
import { failedLine } from '../monitors/monitor-labels'
import {
  TIME,
  notAnOutageLabel,
  postLabel,
  refusalLine,
  snoozeLabel,
  type Blocked,
} from './incident-labels'
import {
  canPostAsPast,
  nextOccurrence,
  snoozeAllowed,
  snoozeChoices,
  suggestSnooze,
  useNow,
} from './incident-model'

interface ActionTarget {
  id: string
  /** How many people a Post would email. */
  subscriberCount: number
  /** Why the guard holds it back; Snooze is left out when it does not post by itself. */
  postBlockedReason: Blocked | null
}

/** Run a downtime action; a refusal is kept to show inline. */
function useAction() {
  const intl = useIntl()
  const mutation = useStatusDowntimeAction()
  const [refusal, setRefusal] = useState<StatusDowntimeActionResult | null>(null)
  const run = async (input: StatusDowntimeAction): Promise<StatusDowntimeActionResult | null> => {
    setRefusal(null)
    try {
      const result = await mutation.mutateAsync(input)
      if (!result.ok) setRefusal(result)
      return result
    } catch (error) {
      toastError(error, failedLine(intl))
      return null
    }
  }
  return { run, refusal, pending: mutation.isPending }
}

/** The incident a successful Post created or reopened. */
function postedIncidentId(result: StatusDowntimeActionResult | null): string | null {
  if (!result?.ok || !('incidentId' in result)) return null
  return typeof result.incidentId === 'string' ? result.incidentId : null
}

function RefusalLine({ result }: { result: StatusDowntimeActionResult | null }) {
  const intl = useIntl()
  const formatDate = useLocalDateFormatter()
  if (!result) return null
  const line = refusalLine(intl, formatDate, result)
  if (!line) return null
  return (
    <p role="alert" className="basis-full text-xs text-destructive">
      {line}
    </p>
  )
}

export function NotPostedActions({
  incident,
  notify = true,
  beforeAct,
  onPosted,
  className,
}: {
  incident: ActionTarget
  /** The Notify subscribers switch on the incident page; off posts without email. */
  notify?: boolean
  /** Runs before any action (the incident page saves an edited draft); false stops it. */
  beforeAct?: () => Promise<boolean>
  onPosted?: (incidentId: string) => void
  className?: string
}) {
  const intl = useIntl()
  const formatDate = useLocalDateFormatter()
  const now = useNow()
  const { run, refusal, pending } = useAction()
  const suggestion = suggestSnooze(now)

  const act = async (input: StatusDowntimeAction) => {
    if (beforeAct && !(await beforeAct())) return null
    return run(input)
  }

  const post = async () => {
    const result = await act({ action: 'post', id: incident.id, notifySubscribers: notify })
    const incidentId = postedIncidentId(result)
    if (incidentId) {
      toast.success(
        intl.formatMessage({ id: 'admin.status.incidents.toast.posted', defaultMessage: 'Posted.' })
      )
      onPosted?.(incidentId)
    }
  }

  const snooze = async (until: Date) => {
    const result = await act({ action: 'snooze', id: incident.id, until })
    if (result?.ok) {
      toast.success(
        intl.formatMessage(
          {
            id: 'admin.status.incidents.toast.snoozed',
            defaultMessage: 'Snoozed. It posts at {time} if still down.',
          },
          { time: formatDate(until, TIME) }
        )
      )
    }
  }

  const dismiss = async () => {
    const result = await act({ action: 'dismiss', id: incident.id })
    if (result?.ok) {
      toast.success(
        intl.formatMessage({
          id: 'admin.status.incidents.toast.dismissed',
          defaultMessage: 'Dismissed as Not an outage.',
        }),
        {
          action: {
            label: intl.formatMessage({
              id: 'admin.status.incidents.undo',
              defaultMessage: 'Undo',
            }),
            onClick: () => void run({ action: 'undo_dismiss', id: incident.id }),
          },
        }
      )
    }
  }

  return (
    <div className={cn('flex flex-wrap items-center gap-2', className)}>
      <Button size="sm" onClick={() => void post()} disabled={pending}>
        {postLabel(intl, notify ? incident.subscriberCount : 0)}
      </Button>
      {canSnoozeHold(incident.postBlockedReason) && (
        <div className="flex items-center">
          <Button
            size="sm"
            variant="outline"
            className="rounded-e-none"
            onClick={() => void snooze(suggestion)}
            disabled={pending}
          >
            {snoozeLabel(intl, formatDate, suggestion)}
          </Button>
          <SnoozePicker now={now} disabled={pending} onPick={(until) => void snooze(until)} />
        </div>
      )}
      <Button size="sm" variant="ghost" onClick={() => void dismiss()} disabled={pending}>
        {notAnOutageLabel(intl)}
      </Button>
      <RefusalLine result={refusal} />
    </div>
  )
}

function SnoozePicker({
  now,
  disabled,
  onPick,
}: {
  now: number
  disabled: boolean
  onPick: (until: Date) => void
}) {
  const intl = useIntl()
  const formatDate = useLocalDateFormatter()
  const [open, setOpen] = useState(false)
  const [typed, setTyped] = useState('')
  const typedAt = typed ? nextOccurrence(typed, now) : null
  const typedOk = typedAt !== null && snoozeAllowed(typedAt, now)

  const pick = (until: Date) => {
    setOpen(false)
    setTyped('')
    onPick(until)
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          size="sm"
          variant="outline"
          className="rounded-s-none border-s-0 px-2"
          disabled={disabled}
          aria-label={intl.formatMessage({
            id: 'admin.status.incidents.snoozeOther',
            defaultMessage: 'Snooze until another time',
          })}
        >
          <ChevronDownIcon className="size-3.5" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-56 p-1">
        <ul className="py-1">
          {snoozeChoices(now).map((at) => (
            <li key={at.getTime()}>
              <button
                type="button"
                className="w-full rounded-md px-2.5 py-1.5 text-start text-sm hover:bg-muted"
                onClick={() => pick(at)}
              >
                {formatDate(at, TIME)}
              </button>
            </li>
          ))}
        </ul>
        <form
          className="flex items-center gap-1.5 border-t border-border/50 p-1.5"
          onSubmit={(e) => {
            e.preventDefault()
            if (typedOk && typedAt) pick(typedAt)
          }}
        >
          <Input
            type="time"
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            className="h-8"
            aria-label={intl.formatMessage({
              id: 'admin.status.incidents.snoozeTime',
              defaultMessage: 'Snooze until',
            })}
          />
          <Button type="submit" size="sm" variant="outline" disabled={!typedOk}>
            {intl.formatMessage({ id: 'admin.status.incidents.snoozeSet', defaultMessage: 'Set' })}
          </Button>
        </form>
      </PopoverContent>
    </Popover>
  )
}

/**
 * The action on a Not posted incident that is over: Post as past incident
 * (resolved, no email), or Undo dismissal for one dismissed as Not an outage.
 */
export function PastIncidentAction({
  downtime,
  onPosted,
  variant = 'link',
}: {
  downtime: {
    id: string
    state: 'not_posted' | 'posted' | 'dismissed'
    endedAt: string | null
    monitorDeleted: boolean
  }
  onPosted?: (incidentId: string) => void
  variant?: 'link' | 'button'
}) {
  const intl = useIntl()
  const { run, refusal, pending } = useAction()
  const dismissed = downtime.state === 'dismissed'
  if (!dismissed && !canPostAsPast(downtime)) return null

  const onClick = async (e: React.MouseEvent) => {
    e.stopPropagation()
    if (dismissed) {
      await run({ action: 'undo_dismiss', id: downtime.id })
      return
    }
    const incidentId = postedIncidentId(await run({ action: 'post_past', id: downtime.id }))
    if (incidentId) onPosted?.(incidentId)
  }
  const label = dismissed
    ? intl.formatMessage({
        id: 'admin.status.incidents.undoDismissal',
        defaultMessage: 'Undo dismissal',
      })
    : intl.formatMessage({
        id: 'admin.status.incidents.postAsPast',
        defaultMessage: 'Post as past incident',
      })

  return (
    <span className="inline-flex flex-col items-end gap-1" onClick={(e) => e.stopPropagation()}>
      {variant === 'button' ? (
        <Button size="sm" variant="outline" onClick={(e) => void onClick(e)} disabled={pending}>
          {label}
        </Button>
      ) : (
        <button
          type="button"
          className="text-xs font-medium underline underline-offset-2 disabled:opacity-50"
          onClick={(e) => void onClick(e)}
          disabled={pending}
        >
          {label}
        </button>
      )}
      <RefusalLine result={refusal} />
    </span>
  )
}
