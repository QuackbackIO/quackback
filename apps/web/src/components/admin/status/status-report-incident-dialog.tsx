/**
 * Report an incident — the fast path: title, what's happening, affected
 * services. Impact is derived from the worst affected service and shown as
 * a read-only note (pin it later in the editor if needed); the notify line
 * states exactly what one email at publish means.
 *
 * Backfill is an explicit MODE ("Log a past incident instead") that
 * reframes the whole dialog, not a toggle that silently rewires the form:
 * historical timestamps appear, notify disappears (backfills never email,
 * enforced server-side), and the incident is created already resolved.
 */
import { FormattedMessage, useIntl } from 'react-intl'
import { useState } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { PlusIcon } from '@heroicons/react/24/solid'
import { ExclamationTriangleIcon } from '@heroicons/react/24/outline'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { Label } from '@/components/ui/label'
import { Checkbox } from '@/components/ui/checkbox'
import { DateTimePicker } from '@/components/ui/datetime-picker'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog'
import { useCreateStatusIncident } from '@/lib/client/mutations/status'
import {
  AffectedComponentsField,
  TemplatePickerButton,
  templateToAffectedRows,
  type AffectedRow,
} from './status-incident-fields'
import { deriveImpact } from '@/lib/shared/status-calc'
import { impactLabel, type StatusIncidentImpact } from './status-admin-colors'
import { toastError } from '@/lib/client/error-notice'

export function ReportIncidentDialog({
  variant = 'default',
  open: openProp,
  onOpenChange,
}: {
  variant?: 'default' | 'outline'
  /** Controlled open state. When provided, the built-in trigger button is hidden. */
  open?: boolean
  onOpenChange?: (open: boolean) => void
}) {
  const intl = useIntl()
  const [internalOpen, setInternalOpen] = useState(false)
  const isControlled = openProp !== undefined
  const open = isControlled ? openProp : internalOpen
  const [backfill, setBackfill] = useState(false)
  const navigate = useNavigate()
  const createMutation = useCreateStatusIncident()
  const [title, setTitle] = useState('')
  const [body, setBody] = useState('')
  const [affected, setAffected] = useState<AffectedRow[]>([])
  // A template's configured impact applies as a pin (impactOverride) —
  // otherwise the template's pre-classified severity would be silently
  // dropped in favor of the derived value.
  const [templateImpact, setTemplateImpact] = useState<StatusIncidentImpact | null>(null)
  // Provenance: which template seeded this report, if any. Survives later edits
  // to the text — applying a template then rewriting still counts as a use.
  const [templateId, setTemplateId] = useState<string | null>(null)
  const [notify, setNotify] = useState(true)
  const [backfillStart, setBackfillStart] = useState<Date | undefined>(undefined)
  const [backfillEnd, setBackfillEnd] = useState<Date | undefined>(undefined)

  function setOpen(next: boolean) {
    if (isControlled) {
      onOpenChange?.(next)
    } else {
      setInternalOpen(next)
    }
  }

  function reset() {
    setBackfill(false)
    setTitle('')
    setBody('')
    setAffected([])
    setTemplateImpact(null)
    setTemplateId(null)
    setNotify(true)
    setBackfillStart(undefined)
    setBackfillEnd(undefined)
    createMutation.reset()
  }

  const derivedImpact = deriveImpact(affected.map((a) => a.componentStatus))
  const effectiveImpact = templateImpact ?? derivedImpact
  const backfillOutOfOrder =
    !!backfillStart && !!backfillEnd && backfillEnd.getTime() <= backfillStart.getTime()
  const canSubmit =
    title.trim().length > 0 &&
    body.trim().length > 0 &&
    affected.length > 0 &&
    (!backfill || (!!backfillStart && !!backfillEnd && !backfillOutOfOrder))

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    if (!canSubmit) return
    try {
      const created = await createMutation.mutateAsync({
        kind: 'incident',
        title: title.trim(),
        status: backfill ? 'resolved' : 'investigating',
        ...(templateImpact ? { impact: templateImpact, impactOverride: true } : {}),
        ...(templateId ? { templateId } : {}),
        affectedComponents: affected,
        body: body.trim(),
        ...(backfill && backfillStart && backfillEnd
          ? {
              backfill: { startedAt: backfillStart, resolvedAt: backfillEnd },
              notifySubscribers: false,
            }
          : { notifySubscribers: notify }),
      })
      setOpen(false)
      reset()
      void navigate({
        to: '/admin/status/incidents/$incidentId',
        params: { incidentId: created.id },
      })
    } catch (error) {
      toastError(
        error,
        intl.formatMessage({
          id: 'admin.status.reportIncidentDialog.failedToReportIncident',
          defaultMessage: 'Failed to report incident',
        })
      )
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        setOpen(o)
        if (!o) reset()
      }}
    >
      {!isControlled && (
        <DialogTrigger asChild>
          <Button size="sm" variant={variant}>
            <PlusIcon className="h-4 w-4 me-1.5" />
            <FormattedMessage
              id="admin.status.reportIncidentDialog.reportIncident"
              defaultMessage="Report incident"
            />
          </Button>
        </DialogTrigger>
      )}
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>
            {backfill
              ? intl.formatMessage({
                  id: 'admin.status.reportIncidentDialog.logAPastIncident',
                  defaultMessage: 'Log a past incident',
                })
              : intl.formatMessage({
                  id: 'admin.status.reportIncidentDialog.reportAnIncident',
                  defaultMessage: 'Report an incident',
                })}
          </DialogTitle>
          <DialogDescription>
            {backfill
              ? intl.formatMessage({
                  id: 'admin.status.reportIncidentDialog.addsAResolvedIncident',
                  defaultMessage:
                    'Adds a resolved incident to your incident history. It does not change uptime or service status, and subscribers are not emailed.',
                })
              : intl.formatMessage({
                  id: 'admin.status.reportIncidentDialog.publishesToYourStatus',
                  defaultMessage: 'Publishes to your status page and emails subscribers once.',
                })}
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <Label htmlFor="report-title">
                <FormattedMessage
                  id="admin.status.reportIncidentDialog.title"
                  defaultMessage="Title"
                />
              </Label>
              <TemplatePickerButton
                label={intl.formatMessage({
                  id: 'admin.status.reportIncidentDialog.startFromTemplate',
                  defaultMessage: 'Start from template',
                })}
                onApply={(t) => {
                  setTitle(t.title)
                  setBody(t.body)
                  setAffected(templateToAffectedRows(t.componentIds, 'incident'))
                  setTemplateId(t.id)
                  setTemplateImpact(
                    t.impact === 'minor' || t.impact === 'major' || t.impact === 'critical'
                      ? t.impact
                      : null
                  )
                }}
              />
            </div>
            <Input
              id="report-title"
              dir="auto"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder={intl.formatMessage({
                id: 'admin.status.reportIncidentDialog.elevatedErrorRatesOn',
                defaultMessage: 'Elevated error rates on the API',
              })}
              required
              autoFocus
            />
          </div>

          <div className="space-y-2">
            <Label htmlFor="report-body">
              <FormattedMessage
                id="admin.status.reportIncidentDialog.whatsHappening"
                defaultMessage="What's happening?"
              />
            </Label>
            <Textarea
              id="report-body"
              dir="auto"
              value={body}
              onChange={(e) => setBody(e.target.value)}
              placeholder={intl.formatMessage({
                id: 'admin.status.reportIncidentDialog.shareWhatsHappeningAnd',
                defaultMessage: "Share what's happening and what you're doing about it…",
              })}
              className="min-h-24"
              required
            />
          </div>

          <div className="space-y-2">
            <Label>
              <FormattedMessage
                id="admin.status.reportIncidentDialog.affectedServices"
                defaultMessage="Affected services"
              />
            </Label>
            <AffectedComponentsField kind="incident" value={affected} onChange={setAffected} />
          </div>

          {affected.length > 0 && (
            <div className="flex items-center gap-2 rounded-lg bg-muted/50 px-3 py-2 text-xs text-muted-foreground">
              <ExclamationTriangleIcon className="h-3.5 w-3.5 shrink-0" />
              <span>
                <FormattedMessage
                  id="admin.status.reportIncidentDialog.impactIs"
                  defaultMessage="Impact: <b></b>"
                  values={{
                    b: () => (
                      <span className="font-semibold text-foreground">
                        {impactLabel(intl, effectiveImpact)}
                      </span>
                    ),
                  }}
                />{' '}
                {templateImpact
                  ? intl.formatMessage({
                      id: 'admin.status.reportIncidentDialog.pinnedByTheApplied',
                      defaultMessage:
                        '· pinned by the applied template. You can change it after publishing.',
                    })
                  : intl.formatMessage({
                      id: 'admin.status.reportIncidentDialog.derivedFromTheWorst',
                      defaultMessage:
                        '· derived from the worst affected service. You can pin it after publishing.',
                    })}
              </span>
            </div>
          )}

          {backfill ? (
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-2">
                <Label>
                  <FormattedMessage
                    id="admin.status.reportIncidentDialog.startedAt"
                    defaultMessage="Started at"
                  />
                </Label>
                <DateTimePicker
                  value={backfillStart}
                  onChange={setBackfillStart}
                  maxDate={new Date()}
                />
              </div>
              <div className="space-y-2">
                <Label>
                  <FormattedMessage
                    id="admin.status.reportIncidentDialog.resolvedAt"
                    defaultMessage="Resolved at"
                  />
                </Label>
                {/* No minDate: the picker would move a time before the start up
                    to the start. The admin's value stays, with the error below. */}
                <DateTimePicker
                  value={backfillEnd}
                  onChange={setBackfillEnd}
                  maxDate={new Date()}
                />
              </div>
              {backfillOutOfOrder && (
                <p className="col-span-2 text-xs text-destructive">
                  <FormattedMessage
                    id="admin.status.reportIncidentDialog.itMustBeResolved"
                    defaultMessage="It must be resolved after it started."
                  />
                </p>
              )}
            </div>
          ) : (
            <label className="flex items-start gap-2 cursor-pointer">
              <Checkbox
                checked={notify}
                onCheckedChange={(c) => setNotify(c === true)}
                className="mt-0.5"
                data-in-label
              />
              <span className="text-sm">
                <FormattedMessage
                  id="admin.status.reportIncidentDialog.emailSubscribers"
                  defaultMessage="Email subscribers"
                />
                <span className="block text-xs text-muted-foreground">
                  <FormattedMessage
                    id="admin.status.reportIncidentDialog.oneEmailAtPublish"
                    defaultMessage="Subscribers are emailed when it publishes. Updates and the resolve can email them too."
                  />
                </span>
              </span>
            </label>
          )}

          <DialogFooter className="sm:justify-between gap-2">
            <button
              type="button"
              className="text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground text-start"
              onClick={() => setBackfill((b) => !b)}
            >
              {backfill
                ? intl.formatMessage({
                    id: 'admin.status.reportIncidentDialog.reportALiveIncident',
                    defaultMessage: 'Report a live incident instead',
                  })
                : intl.formatMessage({
                    id: 'admin.status.reportIncidentDialog.logAPastIncident2',
                    defaultMessage: 'Log a past incident instead',
                  })}
            </button>
            <div className="flex items-center gap-2">
              <Button type="button" variant="outline" onClick={() => setOpen(false)}>
                <FormattedMessage
                  id="admin.status.reportIncidentDialog.cancel"
                  defaultMessage="Cancel"
                />
              </Button>
              <Button type="submit" disabled={!canSubmit || createMutation.isPending}>
                {createMutation.isPending
                  ? intl.formatMessage({
                      id: 'admin.status.reportIncidentDialog.creating',
                      defaultMessage: 'Creating…',
                    })
                  : backfill
                    ? intl.formatMessage({
                        id: 'admin.status.reportIncidentDialog.logPast',
                        defaultMessage: 'Log past incident',
                      })
                    : intl.formatMessage({
                        id: 'admin.status.reportIncidentDialog.publish',
                        defaultMessage: 'Publish incident',
                      })}
              </Button>
            </div>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
