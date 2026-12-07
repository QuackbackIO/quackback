/**
 * Incident/maintenance editor (URL-driven modal, mirrors ChangelogModal's
 * layout): a lifecycle stepper + update composer + timeline in the main
 * column, an autosaving metadata sidebar, and ONE footer action whose label
 * states the transition ("Post update & mark as Monitoring").
 *
 * Separation rule: sidebar details autosave (debounced); the footer only
 * posts updates. Posting is the sole public, timeline-visible act.
 */
import { FormattedMessage, useIntl, type IntlShape } from 'react-intl'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Loader2 } from 'lucide-react'
import { Cog6ToothIcon, EnvelopeIcon, ExclamationTriangleIcon } from '@heroicons/react/24/outline'
import type { StatusIncidentId } from '@quackback/ids'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { Checkbox } from '@/components/ui/checkbox'
import { DateTimePicker } from '@/components/ui/datetime-picker'
import { TimeAgo } from '@/components/ui/time-ago'
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetTrigger } from '@/components/ui/sheet'
import { ModalHeader } from '@/components/shared/modal-header'
import { ModalFooter } from '@/components/shared/modal-footer'
import { EmptyState } from '@/components/shared/empty-state'
import { UrlModalShell } from '@/components/shared/url-modal-shell'
import { useUrlModal } from '@/lib/client/hooks/use-url-modal'
import { useKeyboardSubmit } from '@/lib/client/hooks/use-keyboard-submit'
import { useDebouncedSave } from '@/lib/client/hooks/use-debounced-save'
import { SidebarContainer, StatusSelect } from '@/components/shared/sidebar-primitives'
import {
  statusComponentQueries,
  statusIncidentQueries,
  statusKeys,
  type StatusComponentChoices,
  type StatusIncidentAdminDetail,
} from '@/lib/client/queries/status'
import { useUpdateStatusIncident, usePostStatusIncidentUpdate } from '@/lib/client/mutations/status'
import { defaultNotifyOnUpdate } from '@/lib/shared/status-update-notify'
import {
  AffectedComponentsField,
  TemplatePickerButton,
  type AffectedRow,
} from './status-incident-fields'
import { StatusLifecycleStepper } from './status-lifecycle-stepper'
import {
  IMPACT_COLORS,
  impactLabel,
  LIFECYCLE_COLORS,
  lifecycleLabel,
  isTerminalLifecycle,
  lifecycleValuesForKind,
  type StatusIncidentImpact,
  type StatusIncidentLifecycle,
} from './status-admin-colors'
import { toastError } from '@/lib/client/error-notice'

const PINNABLE_IMPACTS = ['minor', 'major', 'critical'] as const

function impactPinOptions(intl: IntlShape) {
  return PINNABLE_IMPACTS.map((value) => ({
    value,
    label: impactLabel(intl, value),
    color: IMPACT_COLORS[value],
  }))
}

interface DetailsState {
  title: string
  impact: StatusIncidentImpact
  impactOverride: boolean
  affected: AffectedRow[]
  scheduledStart: Date | undefined
  scheduledEnd: Date | undefined
  autoStart: boolean
  autoComplete: boolean
}

function detailsFromIncident(incident: StatusIncidentAdminDetail): DetailsState {
  return {
    title: incident.title,
    impact:
      incident.impact === 'maintenance' || incident.impact === 'none' ? 'minor' : incident.impact,
    impactOverride: incident.impactOverride,
    affected: incident.affectedComponents.map((c) => ({
      componentId: c.componentId,
      componentStatus: c.componentStatus,
    })),
    scheduledStart: incident.scheduledStartAt ? new Date(incident.scheduledStartAt) : undefined,
    scheduledEnd: incident.scheduledEndAt ? new Date(incident.scheduledEndAt) : undefined,
    autoStart: incident.autoStart,
    autoComplete: incident.autoComplete,
  }
}

type WindowFields = Pick<
  DetailsState,
  'scheduledStart' | 'scheduledEnd' | 'autoStart' | 'autoComplete'
>

function windowFields(details: DetailsState): WindowFields {
  const { scheduledStart, scheduledEnd, autoStart, autoComplete } = details
  return { scheduledStart, scheduledEnd, autoStart, autoComplete }
}

/** Equal, comparing dates by the instant they hold. */
function sameValue(a: unknown, b: unknown): boolean {
  return a instanceof Date && b instanceof Date ? a.getTime() === b.getTime() : a === b
}

/** The sidebar after a post answers: each window field takes the post's
 *  value, unless it was changed while the post was in flight (it no longer
 *  matches what was there when the post was sent), in which case the edit
 *  stands. `edited` says whether any did. */
function mergePostedWindow(
  current: DetailsState,
  sent: WindowFields,
  posted: WindowFields
): { next: DetailsState; edited: boolean } {
  const next = { ...current }
  let edited = false
  for (const key of Object.keys(posted) as Array<keyof WindowFields>) {
    if (sameValue(current[key], sent[key])) {
      Object.assign(next, { [key]: posted[key] })
    } else {
      edited = true
    }
  }
  return { next, edited }
}

/** A window's end must come after its start (the server rejects it too). */
function windowInOrder(details: Pick<DetailsState, 'scheduledStart' | 'scheduledEnd'>): boolean {
  const { scheduledStart, scheduledEnd } = details
  return !scheduledStart || !scheduledEnd || scheduledEnd.getTime() > scheduledStart.getTime()
}

/** Id → name for every service in the picker's list. */
function choiceNames(data: StatusComponentChoices | undefined): Array<[string, string]> {
  if (!data) return []
  return [...data.groups.flatMap((g) => g.components), ...data.ungrouped].map((c) => [c.id, c.name])
}

/** "Webhooks was deleted and removed from this incident." Names that are no
 *  longer known are counted instead. */
export function deletedServicesNotice(intl: IntlShape, names: Array<string | undefined>): string {
  const known = names.filter((n): n is string => !!n)
  if (known.length === names.length) {
    return intl.formatMessage(
      {
        id: 'admin.status.incidentEditor.namedDeleted',
        defaultMessage:
          '{count, plural, one {{names} was deleted and removed from this incident.} other {{names} were deleted and removed from this incident.}}',
      },
      { count: names.length, names: intl.formatList(known, { style: 'long', type: 'conjunction' }) }
    )
  }
  return intl.formatMessage(
    {
      id: 'admin.status.incidentEditor.countDeleted',
      defaultMessage:
        '{count, plural, one {A service was deleted and removed from this incident.} other {# services were deleted and removed from this incident.}}',
    },
    { count: names.length }
  )
}

/** A duration in Intl's narrow units ("45m", "2h 15m", "3d 4h" in English). */
function formatDuration(intl: IntlShape, startIso: string, endIso: string | null): string {
  const start = new Date(startIso).getTime()
  const end = endIso ? new Date(endIso).getTime() : Date.now()
  const mins = Math.max(0, Math.round((end - start) / 60_000))
  const unit = (value: number, name: 'minute' | 'hour' | 'day') =>
    intl.formatNumber(value, { style: 'unit', unit: name, unitDisplay: 'narrow' })
  if (mins < 60) return unit(mins, 'minute')
  const hours = Math.floor(mins / 60)
  if (hours < 48) return `${unit(hours, 'hour')} ${unit(mins % 60, 'minute')}`
  return `${unit(Math.floor(hours / 24), 'day')} ${unit(hours % 24, 'hour')}`
}

function nextStage(
  kind: 'incident' | 'maintenance',
  current: StatusIncidentLifecycle
): StatusIncidentLifecycle {
  const stages = lifecycleValuesForKind(kind)
  const idx = stages.indexOf(current)
  return stages[Math.min(idx + 1, stages.length - 1)]
}

// ─── Editor ─────────────────────────────────────────────────────────────

function StatusIncidentEditorContent({
  incidentId,
  onClose,
}: {
  incidentId: StatusIncidentId
  onClose: () => void
}) {
  const intl = useIntl()
  const {
    data: incident,
    isLoading,
    isError,
    isFetching,
    refetch,
  } = useQuery(statusIncidentQueries.detail(incidentId))
  const updateMutation = useUpdateStatusIncident()
  const postMutation = usePostStatusIncidentUpdate()

  // ── Sidebar details: initialized once, then autosaved (debounced) ──
  const [details, setDetails] = useState<DetailsState | null>(null)
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved'>('idle')
  const [mobileSettingsOpen, setMobileSettingsOpen] = useState(false)

  // ── Composer ──
  const [target, setTarget] = useState<StatusIncidentLifecycle | null>(null)
  const [body, setBody] = useState('')
  const [restore, setRestore] = useState(true)
  // "Notify subscribers" as the poster set it; null follows the default for
  // the stage being posted, and picking another stage goes back to it.
  const [notifyChoice, setNotifyChoice] = useState<boolean | null>(null)
  // Provenance: the template the composer inserted, if any. Rides along with
  // the posted update even if the operator rewrites the inserted text.
  const [templateId, setTemplateId] = useState<string | null>(null)

  useEffect(() => {
    if (incident && details === null) {
      setDetails(detailsFromIncident(incident))
      setTarget(nextStage(incident.kind, incident.status as StatusIncidentLifecycle))
    }
  }, [incident, details])

  // ── Services deleted while the editor is open ──
  // The server leaves a deleted service out of the incident (its detail and
  // every save response), but the sidebar, initialized once, would keep it
  // ticked and every autosave would send it again only to be dropped. When
  // the server's copy loses a service the sidebar still has, take it out of
  // the sidebar too and say so. This is a sync, not an edit: nothing saves.
  const [removedNotice, setRemovedNotice] = useState<string | null>(null)
  const { data: serviceChoices } = useQuery(statusComponentQueries.choices())
  const queryClient = useQueryClient()
  const serviceNames = useRef(new Map<string, string>())
  useEffect(() => {
    for (const c of incident?.affectedComponents ?? []) {
      serviceNames.current.set(c.componentId, c.name)
    }
  }, [incident])
  useEffect(() => {
    for (const [id, name] of choiceNames(serviceChoices)) serviceNames.current.set(id, name)
  }, [serviceChoices])

  function dropDeletedServices(ids: string[]) {
    if (ids.length === 0) return
    const gone = new Set(ids)
    setDetails((prev) => {
      if (!prev || !prev.affected.some((a) => gone.has(a.componentId))) return prev
      const next = { ...prev, affected: prev.affected.filter((a) => !gone.has(a.componentId)) }
      // A pending autosave would send the deleted service again.
      if (detailsSave.hasPending()) detailsSave.queue(next)
      return next
    })
    setRemovedNotice(
      deletedServicesNotice(
        intl,
        ids.map((id) => serviceNames.current.get(id))
      )
    )
    // The picker's list is as stale as the incident was: reload it so the
    // deleted service isn't offered again.
    void queryClient.invalidateQueries({ queryKey: statusKeys.components() })
  }

  // A refetch, or a response merged into the cache: a service the server had
  // linked before and no longer has.
  const linkedOnServer = useRef<Set<string> | null>(null)
  useEffect(() => {
    if (!incident) return
    const linked = new Set<string>(incident.affectedComponents.map((c) => c.componentId))
    const before = linkedOnServer.current
    linkedOnServer.current = linked
    if (!before || !details) return
    dropDeletedServices(
      details.affected.map((a) => a.componentId).filter((id) => before.has(id) && !linked.has(id))
    )
    // Only a change in the server's copy can drop a service.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [incident])

  const { mutateAsync: saveDetailsAsync } = updateMutation
  /** False when the save failed (and said so); true when it saved, or when
   *  the details are incomplete and the sidebar says they aren't saved. */
  async function flushSave(next: DetailsState, kind: 'incident' | 'maintenance'): Promise<boolean> {
    if (next.title.trim().length === 0 || next.affected.length === 0) return true
    if (kind === 'maintenance' && !windowInOrder(next)) return true
    setSaveState('saving')
    try {
      const saved = await saveDetailsAsync({
        id: incidentId,
        title: next.title.trim(),
        ...(kind === 'incident'
          ? { impact: next.impact, impactOverride: next.impactOverride }
          : {}),
        affectedComponents: next.affected,
        ...(kind === 'maintenance'
          ? {
              scheduledStartAt: next.scheduledStart ?? null,
              scheduledEndAt: next.scheduledEnd ?? null,
              autoStart: next.autoStart,
              autoComplete: next.autoComplete,
            }
          : {}),
      })
      // A service sent but not linked in the response was deleted, including
      // one ticked since the editor loaded.
      const linked = new Set<string>(saved.affectedComponents.map((c) => c.componentId))
      dropDeletedServices(next.affected.map((a) => a.componentId).filter((id) => !linked.has(id)))
      setSaveState('saved')
      return true
    } catch (error) {
      setSaveState('idle')
      toastError(
        error,
        intl.formatMessage({
          id: 'admin.status.incidentEditor.failedToSaveDetails',
          defaultMessage: 'Failed to save details',
        })
      )
      // The save may have failed on a service deleted since; the server's
      // copy says which.
      void refetch()
      return false
    }
  }

  const kindRef = useRef<'incident' | 'maintenance'>('incident')
  if (incident) kindRef.current = incident.kind
  // Saves sent and not answered yet. Posting waits for them (see handlePost).
  const inFlightSaves = useRef(new Set<Promise<boolean>>())
  // Debounced autosave with flush-on-unmount (shared hook; same mechanism
  // as the status settings page's text fields).
  const detailsSave = useDebouncedSave<DetailsState>((next) => {
    const saving = flushSave(next, kindRef.current)
    inFlightSaves.current.add(saving)
    void saving.finally(() => inFlightSaves.current.delete(saving))
  }, 800)

  function patchDetails(patch: Partial<DetailsState>) {
    if (!incident) return
    if (patch.affected) setRemovedNotice(null)
    setDetails((prev) => {
      if (!prev) return prev
      const next = { ...prev, ...patch }
      detailsSave.queue(next)
      return next
    })
  }

  // ── Post update ──
  const currentStatus = incident?.status as StatusIncidentLifecycle | undefined
  const effectiveTarget = target ?? currentStatus ?? 'investigating'
  const terminal = isTerminalLifecycle(effectiveTarget)
  const notify =
    notifyChoice ??
    (!!incident &&
      defaultNotifyOnUpdate({
        kind: incident.kind,
        fromStatus: incident.status,
        toStatus: effectiveTarget,
        backfilled: incident.backfilled,
        publishEmailed: incident.notifySubscribers,
      }))

  // The sidebar as last rendered, for handlePost to read after its awaits.
  const detailsRef = useRef(details)
  detailsRef.current = details

  const posting = useRef(false)
  async function handlePost() {
    if (!incident || !body.trim() || postMutation.isPending || posting.current) return
    posting.current = true
    try {
      // A sidebar edit still waiting out its debounce was made before this
      // post. Save it now, and let any save already sent finish, so neither
      // lands after the post and writes the window as it was before the
      // transition (its start, or automation the post switched off) back.
      // If one fails, don't post: the post would act on the details as the
      // server still has them. The failed save has said so, and the update
      // stays in the composer to post again.
      detailsSave.flush()
      const saved = await Promise.all(inFlightSaves.current)
      if (saved.includes(false)) return
      const sentWindow = detailsRef.current ? windowFields(detailsRef.current) : null
      const posted = await postMutation.mutateAsync({
        id: incidentId,
        status: effectiveTarget,
        body: body.trim(),
        skipRestore: terminal ? !restore : undefined,
        // A logged past incident never emails, so it has no choice to send.
        ...(incident.backfilled ? {} : { notifySubscribers: notify }),
        ...(templateId ? { templateId } : {}),
      })
      // Reopening or moving a window back can switch its automation off
      // server-side. Take the server's window into the sidebar, or the next
      // autosave would write stale values back; that includes a save queued
      // by an edit made while the post was in flight. A window field the
      // operator changed during the post keeps their value instead, and is
      // saved on top of the post.
      if (posted.kind === 'maintenance' && sentWindow) {
        const postedWindow: WindowFields = {
          scheduledStart: posted.scheduledStartAt ? new Date(posted.scheduledStartAt) : undefined,
          scheduledEnd: posted.scheduledEndAt ? new Date(posted.scheduledEndAt) : undefined,
          autoStart: posted.autoStart,
          autoComplete: posted.autoComplete,
        }
        setDetails((prev) => {
          if (!prev) return prev
          const { next, edited } = mergePostedWindow(prev, sentWindow, postedWindow)
          if (edited || detailsSave.hasPending()) detailsSave.queue(next)
          return next
        })
      }
      setBody('')
      setRestore(true)
      setNotifyChoice(null)
      setTemplateId(null)
      setTarget(nextStage(incident.kind, effectiveTarget))
      toast.success(
        intl.formatMessage({
          id: 'admin.status.incidentEditor.updatePosted',
          defaultMessage: 'Update posted',
        })
      )
    } catch (error) {
      toastError(
        error,
        intl.formatMessage({
          id: 'admin.status.incidentEditor.failedToPostUpdate',
          defaultMessage: 'Failed to post update',
        })
      )
    } finally {
      posting.current = false
    }
  }

  const handleKeyDown = useKeyboardSubmit(handlePost)

  // A failed load would otherwise spin forever; say so and offer a retry.
  if (isError && !incident) {
    return (
      <EditorUnavailable
        onClose={onClose}
        title={intl.formatMessage({
          id: 'admin.status.incidentEditor.couldntLoadThisIncident',
          defaultMessage: "Couldn't load this incident",
        })}
        description={intl.formatMessage({
          id: 'admin.status.incidentEditor.somethingWentWrongLoading',
          defaultMessage: 'Something went wrong loading it. Check your connection and try again.',
        })}
        action={
          <Button variant="outline" size="sm" onClick={() => void refetch()} disabled={isFetching}>
            {isFetching
              ? intl.formatMessage({
                  id: 'admin.status.incidentEditor.retrying',
                  defaultMessage: 'Retrying…',
                })
              : intl.formatMessage({
                  id: 'admin.status.incidentEditor.tryAgain',
                  defaultMessage: 'Try again',
                })}
          </Button>
        }
      />
    )
  }

  if (incident === null) return <IncidentNotFound onClose={onClose} />

  if (isLoading || !incident || !details) {
    return (
      <div className="flex items-center justify-center h-[400px]">
        <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
      </div>
    )
  }

  const reachedAt: Partial<Record<StatusIncidentLifecycle, string>> = {}
  for (const u of incident.updates) {
    const s = u.status as StatusIncidentLifecycle
    if (!reachedAt[s]) reachedAt[s] = u.createdAt
  }

  const submitLabel = postMutation.isPending
    ? intl.formatMessage({ id: 'admin.status.incidentEditor.posting', defaultMessage: 'Posting…' })
    : effectiveTarget === currentStatus
      ? intl.formatMessage({
          id: 'admin.status.incidentEditor.postUpdate',
          defaultMessage: 'Post update',
        })
      : effectiveTarget === 'resolved'
        ? intl.formatMessage({
            id: 'admin.status.incidentEditor.postResolve',
            defaultMessage: 'Post update & resolve',
          })
        : effectiveTarget === 'completed'
          ? intl.formatMessage({
              id: 'admin.status.incidentEditor.postComplete',
              defaultMessage: 'Post update & complete',
            })
          : currentStatus && isTerminalLifecycle(currentStatus)
            ? intl.formatMessage(
                {
                  id: 'admin.status.incidentEditor.postReopen',
                  defaultMessage: 'Post update & reopen as {stage}',
                },
                { stage: lifecycleLabel(intl, effectiveTarget) }
              )
            : intl.formatMessage(
                {
                  id: 'admin.status.incidentEditor.postMark',
                  defaultMessage: 'Post update & mark as {stage}',
                },
                { stage: lifecycleLabel(intl, effectiveTarget) }
              )

  const sidebar = (
    <EditorSidebarContent
      incident={incident}
      details={details}
      onPatch={patchDetails}
      saveState={saveState}
      removedNotice={removedNotice}
    />
  )

  return (
    <div className="flex flex-col h-full" onKeyDown={handleKeyDown}>
      <ModalHeader
        section={
          incident.kind === 'maintenance'
            ? intl.formatMessage({
                id: 'admin.status.incidentEditor.sectionMaintenance',
                defaultMessage: 'Maintenance',
              })
            : intl.formatMessage({
                id: 'admin.status.incidentEditor.sectionIncidents',
                defaultMessage: 'Incidents',
              })
        }
        title={details.title || incident.title}
        onClose={onClose}
        viewUrl={`/status/${incidentId}`}
      />

      <div className="flex flex-1 min-h-0">
        {/* Main column: stepper + composer + timeline */}
        <div className="flex-1 min-w-0 overflow-y-auto px-5 sm:px-7 py-6">
          <StatusLifecycleStepper
            kind={incident.kind}
            current={incident.status as StatusIncidentLifecycle}
            target={effectiveTarget}
            reachedAt={reachedAt}
            onSelect={(stage) => {
              if (stage !== effectiveTarget) setNotifyChoice(null)
              setTarget(stage)
            }}
            disabled={postMutation.isPending}
            // A logged past incident stays history; the server refuses a reopen.
            canReopen={!incident.backfilled}
          />

          <div className="mt-6">
            <p className="text-xs text-muted-foreground mb-2">
              <FormattedMessage
                id="admin.status.incidentEditor.postingAs"
                defaultMessage="Posting as <stage></stage>"
                values={{
                  stage: () => (
                    <span
                      className="font-semibold"
                      style={{ color: LIFECYCLE_COLORS[effectiveTarget] }}
                    >
                      {lifecycleLabel(intl, effectiveTarget)}
                    </span>
                  ),
                }}
              />
              <span className="text-muted-foreground/60">
                {' '}
                <FormattedMessage
                  id="admin.status.incidentEditor.clickAStepAbove"
                  defaultMessage="· click a step above to change"
                />
              </span>
            </p>
            <div className="rounded-xl border border-border/60 shadow-sm overflow-hidden focus-within:border-ring/50">
              <Textarea
                dir="auto"
                value={body}
                onChange={(e) => setBody(e.target.value)}
                placeholder={intl.formatMessage({
                  id: 'admin.status.incidentEditor.whatsTheLatestThis',
                  defaultMessage: "What's the latest? This appears on the public status page.",
                })}
                className="min-h-24 border-0 focus-visible:ring-0 resize-y"
              />
              <div className="flex items-center gap-2 px-3 py-2 border-t border-border/40 bg-muted/30">
                <TemplatePickerButton
                  label={intl.formatMessage({
                    id: 'admin.status.incidentEditor.insertTemplate',
                    defaultMessage: 'Insert template',
                  })}
                  onApply={(t) => {
                    setBody((b) => (b ? `${b}\n\n${t.body}` : t.body))
                    setTemplateId(t.id)
                  }}
                />
                <div className="ms-auto flex flex-wrap items-center justify-end gap-x-4 gap-y-1">
                  {terminal && (
                    <label className="flex items-center gap-2 text-xs text-muted-foreground cursor-pointer">
                      <Checkbox
                        checked={restore}
                        onCheckedChange={(c) => setRestore(c === true)}
                        data-in-label
                      />
                      <FormattedMessage
                        id="admin.status.incidentEditor.restoreAffectedServicesTo"
                        defaultMessage="Restore affected services to operational"
                      />
                    </label>
                  )}
                  {!incident.backfilled && (
                    <label className="flex items-center gap-2 text-xs text-muted-foreground cursor-pointer">
                      <Checkbox
                        checked={notify}
                        onCheckedChange={(c) => setNotifyChoice(c === true)}
                        data-in-label
                      />
                      <FormattedMessage
                        id="admin.status.incidentEditor.notifySubscribers"
                        defaultMessage="Notify subscribers"
                      />
                    </label>
                  )}
                </div>
              </div>
            </div>
            <p className="flex items-start gap-1.5 text-xs text-muted-foreground mt-2.5">
              <EnvelopeIcon className="h-3.5 w-3.5 mt-px shrink-0" />
              {incident.backfilled
                ? intl.formatMessage({
                    id: 'admin.status.incidentEditor.backfilledIncidentSubscribersWere',
                    defaultMessage: 'Backfilled incident: subscribers were never emailed.',
                  })
                : !incident.notifySubscribers
                  ? intl.formatMessage({
                      id: 'admin.status.incidentEditor.notEmailed',
                      defaultMessage:
                        'Subscribers were not emailed: "Email subscribers" was off when this was published. Updates appear on the status page and in-app.',
                    })
                  : incident.notifiedAt
                    ? intl.formatMessage({
                        id: 'admin.status.incidentEditor.emailedOnce',
                        defaultMessage:
                          'Subscribers were emailed when this was published. An update is emailed when "Notify subscribers" is on.',
                      })
                    : intl.formatMessage({
                        id: 'admin.status.incidentEditor.emailedAtPublish',
                        defaultMessage:
                          'Subscribers are emailed when this is published. An update is emailed when "Notify subscribers" is on.',
                      })}
            </p>
          </div>

          <div className="mt-8">
            <h3 className="text-[11px] font-semibold text-muted-foreground mb-4">
              <FormattedMessage
                id="admin.status.incidentEditor.timeline"
                defaultMessage="Timeline"
              />
            </h3>
            <IncidentTimeline incident={incident} />
          </div>
        </div>

        {/* Metadata sidebar (desktop) */}
        <SidebarContainer>{sidebar}</SidebarContainer>
      </div>

      <ModalFooter
        onCancel={onClose}
        submitLabel={submitLabel}
        isPending={postMutation.isPending}
        submitType="button"
        onSubmit={handlePost}
        submitDisabled={!body.trim()}
        hintAction={intl.formatMessage({
          id: 'admin.status.incidentEditor.hintToPost',
          defaultMessage: 'to post',
        })}
      >
        <Sheet open={mobileSettingsOpen} onOpenChange={setMobileSettingsOpen}>
          <SheetTrigger asChild>
            <Button type="button" variant="outline" size="sm" className="lg:hidden">
              <Cog6ToothIcon className="h-4 w-4 me-1.5" />
              <FormattedMessage id="admin.status.incidentEditor.details" defaultMessage="Details" />
            </Button>
          </SheetTrigger>
          <SheetContent side="bottom" className="h-[70vh]">
            <SheetHeader>
              <SheetTitle>
                <FormattedMessage
                  id="admin.status.incidentEditor.incidentDetails"
                  defaultMessage="Incident details"
                />
              </SheetTitle>
            </SheetHeader>
            <div className="py-4 overflow-y-auto space-y-5">{sidebar}</div>
          </SheetContent>
        </Sheet>
      </ModalFooter>
    </div>
  )
}

function IncidentNotFound({ onClose }: { onClose: () => void }) {
  const intl = useIntl()
  return (
    <EditorUnavailable
      onClose={onClose}
      title={intl.formatMessage({
        id: 'admin.status.incidentEditor.incidentNotFound',
        defaultMessage: 'Incident not found',
      })}
      description={intl.formatMessage({
        id: 'admin.status.incidentEditor.itMayHaveBeen',
        defaultMessage: 'It may have been deleted, or the link is wrong.',
      })}
    />
  )
}

function EditorUnavailable({
  onClose,
  title,
  description,
  action,
}: {
  onClose: () => void
  title: string
  description: string
  action?: React.ReactNode
}) {
  const intl = useIntl()
  return (
    <div className="flex flex-col h-full">
      <ModalHeader
        section={intl.formatMessage({
          id: 'admin.status.incidentEditor.sectionIncidents',
          defaultMessage: 'Incidents',
        })}
        title={title}
        onClose={onClose}
        hideCopyLink
      />
      <EmptyState
        icon={ExclamationTriangleIcon}
        title={title}
        description={description}
        action={action}
        className="flex-1"
      />
    </div>
  )
}

// ─── Sidebar ────────────────────────────────────────────────────────────

function SideSection({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="space-y-1.5">
      <p className="text-[11px] font-semibold text-muted-foreground">{label}</p>
      {children}
    </div>
  )
}

function EditorSidebarContent({
  incident,
  details,
  onPatch,
  saveState,
  removedNotice,
}: {
  incident: StatusIncidentAdminDetail
  details: DetailsState
  onPatch: (patch: Partial<DetailsState>) => void
  saveState: 'idle' | 'saving' | 'saved'
  /** Services the server dropped because they were deleted. */
  removedNotice: string | null
}) {
  const intl = useIntl()
  const lifecycle = incident.status as StatusIncidentLifecycle

  return (
    <>
      <SideSection
        label={intl.formatMessage({
          id: 'admin.status.incidentEditor.status',
          defaultMessage: 'Status',
        })}
      >
        <span
          className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium"
          style={{
            color: LIFECYCLE_COLORS[lifecycle],
            backgroundColor: `${LIFECYCLE_COLORS[lifecycle]}1a`,
          }}
        >
          <span
            className="h-1.5 w-1.5 rounded-full"
            style={{ backgroundColor: LIFECYCLE_COLORS[lifecycle] }}
          />
          {lifecycleLabel(intl, lifecycle)}
        </span>
        <p className="text-[11px] text-muted-foreground">
          <FormattedMessage
            id="admin.status.incidentEditor.changesWhenYouPost"
            defaultMessage="Changes when you post an update."
          />
        </p>
      </SideSection>

      {incident.kind === 'incident' && (
        <SideSection
          label={intl.formatMessage({
            id: 'admin.status.incidentEditor.impact',
            defaultMessage: 'Impact',
          })}
        >
          {details.impactOverride ? (
            <div className="space-y-1">
              <StatusSelect
                value={details.impact}
                options={impactPinOptions(intl)}
                onChange={(v) => onPatch({ impact: v as StatusIncidentImpact })}
              />
              <p className="text-[11px] text-muted-foreground">
                <FormattedMessage
                  id="admin.status.incidentEditor.pinned"
                  defaultMessage="Pinned."
                />{' '}
                <button
                  type="button"
                  className="underline underline-offset-2 hover:text-foreground"
                  onClick={() => onPatch({ impactOverride: false })}
                >
                  <FormattedMessage
                    id="admin.status.incidentEditor.deriveFromAffectedServices"
                    defaultMessage="Derive from affected services instead"
                  />
                </button>
              </p>
            </div>
          ) : (
            <div className="space-y-1">
              <p className="text-sm">
                <span className="font-semibold">{impactLabel(intl, incident.impact)}</span>
                <span className="text-xs text-muted-foreground">
                  {' '}
                  <FormattedMessage
                    id="admin.status.incidentEditor.derived"
                    defaultMessage="· derived"
                  />
                </span>
              </p>
              <p className="text-[11px] text-muted-foreground">
                <FormattedMessage
                  id="admin.status.incidentEditor.worstSets"
                  defaultMessage="The worst affected service sets the impact."
                />{' '}
                <button
                  type="button"
                  className="underline underline-offset-2 hover:text-foreground"
                  onClick={() => onPatch({ impactOverride: true })}
                >
                  <FormattedMessage
                    id="admin.status.incidentEditor.pinADifferentImpact"
                    defaultMessage="Pin a different impact"
                  />
                </button>
              </p>
            </div>
          )}
        </SideSection>
      )}

      {incident.kind === 'maintenance' && (
        <SideSection
          label={intl.formatMessage({
            id: 'admin.status.incidentEditor.window',
            defaultMessage: 'Window',
          })}
        >
          <div className="space-y-2">
            <div className="space-y-1">
              <Label className="text-xs text-muted-foreground">
                <FormattedMessage
                  id="admin.status.incidentEditor.scheduledStart"
                  defaultMessage="Scheduled start"
                />
              </Label>
              <DateTimePicker
                value={details.scheduledStart}
                onChange={(d) => onPatch({ scheduledStart: d })}
              />
            </div>
            <div className="space-y-1">
              <Label className="text-xs text-muted-foreground">
                <FormattedMessage
                  id="admin.status.incidentEditor.scheduledEnd"
                  defaultMessage="Scheduled end"
                />
              </Label>
              <DateTimePicker
                value={details.scheduledEnd}
                onChange={(d) => onPatch({ scheduledEnd: d })}
              />
            </div>
            {!windowInOrder(details) && (
              <p className="text-[11px] text-destructive">
                <FormattedMessage
                  id="admin.status.incidentEditor.theEndMustBe"
                  defaultMessage="The end must be after the start. Changes are not saved until it is."
                />
              </p>
            )}
            <label className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
              <FormattedMessage
                id="admin.status.incidentEditor.autoStartAtScheduled"
                defaultMessage="Auto-start at scheduled time"
              />
              <Switch
                checked={details.autoStart}
                onCheckedChange={(c) => onPatch({ autoStart: c })}
              />
            </label>
            <label className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
              <FormattedMessage
                id="admin.status.incidentEditor.autoCompleteAtEnd"
                defaultMessage="Auto-complete at end time"
              />
              <Switch
                checked={details.autoComplete}
                onCheckedChange={(c) => onPatch({ autoComplete: c })}
              />
            </label>
          </div>
        </SideSection>
      )}

      <SideSection
        label={intl.formatMessage({
          id: 'admin.status.incidentEditor.affectedServices',
          defaultMessage: 'Affected services',
        })}
      >
        <AffectedComponentsField
          kind={incident.kind}
          value={details.affected}
          onChange={(next) => onPatch({ affected: next })}
        />
        {removedNotice && (
          <p role="status" className="text-[11px] text-muted-foreground">
            {removedNotice}
          </p>
        )}
        {details.affected.length === 0 && (
          <p className="text-[11px] text-destructive">
            <FormattedMessage
              id="admin.status.incidentEditor.selectAtLeastOne"
              defaultMessage="Select at least one service. Changes are not saved until one is selected."
            />
          </p>
        )}
      </SideSection>

      <SideSection
        label={intl.formatMessage({
          id: 'admin.status.incidentEditor.started',
          defaultMessage: 'Started',
        })}
      >
        {incident.kind === 'maintenance' && incident.status === 'scheduled' ? (
          // Until a window starts, startedAt only holds its planned start.
          <p className="text-sm text-muted-foreground">
            <FormattedMessage
              id="admin.status.incidentEditor.notStartedYet"
              defaultMessage="Not started yet"
            />
          </p>
        ) : (
          <>
            <p className="text-sm">
              <TimeAgo date={incident.startedAt} />
            </p>
            <p className="text-[11px] text-muted-foreground">
              {incident.resolvedAt
                ? intl.formatMessage(
                    {
                      id: 'admin.status.incidentEditor.lasted',
                      defaultMessage: 'Lasted {duration}',
                    },
                    { duration: formatDuration(intl, incident.startedAt, incident.resolvedAt) }
                  )
                : intl.formatMessage(
                    {
                      id: 'admin.status.incidentEditor.ongoingFor',
                      defaultMessage: 'Ongoing for {duration}',
                    },
                    { duration: formatDuration(intl, incident.startedAt, null) }
                  )}
            </p>
          </>
        )}
      </SideSection>

      <SideSection
        label={intl.formatMessage({
          id: 'admin.status.incidentEditor.title',
          defaultMessage: 'Title',
        })}
      >
        <Input
          dir="auto"
          value={details.title}
          onChange={(e) => onPatch({ title: e.target.value })}
          className="h-8 text-sm"
        />
        {details.title.trim().length === 0 ? (
          <p className="text-[11px] text-destructive h-3.5">
            <FormattedMessage
              id="admin.status.incidentEditor.addATitleChanges"
              defaultMessage="Add a title. Changes are not saved without one."
            />
          </p>
        ) : (
          <p className="text-[11px] text-muted-foreground h-3.5">
            {saveState === 'saving'
              ? intl.formatMessage({
                  id: 'admin.status.incidentEditor.saving',
                  defaultMessage: 'Saving…',
                })
              : saveState === 'saved'
                ? intl.formatMessage({
                    id: 'admin.status.incidentEditor.saved',
                    defaultMessage: 'Saved',
                  })
                : intl.formatMessage({
                    id: 'admin.status.incidentEditor.autosave',
                    defaultMessage: 'Details save automatically.',
                  })}
          </p>
        )}
      </SideSection>
    </>
  )
}

// ─── Timeline ───────────────────────────────────────────────────────────

function IncidentTimeline({ incident }: { incident: StatusIncidentAdminDetail }) {
  const intl = useIntl()
  const updates = useMemo(
    () =>
      [...incident.updates].sort(
        (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
      ),
    [incident.updates]
  )
  const firstUpdateId = updates[updates.length - 1]?.id
  // A row published with "Email subscribers" off is stamped notified_at too,
  // without a send; the publisher's choice says whether it was emailed.
  const emailed = incident.notifySubscribers && !!incident.notifiedAt && !incident.backfilled

  return (
    <div>
      {updates.map((u, i) => {
        const s = u.status as StatusIncidentLifecycle
        const isPublishRow = u.id === firstUpdateId
        return (
          <div key={u.id} className="relative flex gap-3 pb-6 last:pb-0">
            {i < updates.length - 1 && (
              <span
                aria-hidden="true"
                className="absolute start-[5px] top-4 bottom-0 w-0.5 rounded-full bg-border/80"
              />
            )}
            <span
              className="relative z-[1] mt-1 h-3 w-3 shrink-0 rounded-full border-2 border-card"
              style={{ backgroundColor: LIFECYCLE_COLORS[s], boxShadow: '0 0 0 1px var(--border)' }}
            />
            <div className="flex-1 min-w-0">
              <div className="flex items-baseline gap-2 flex-wrap">
                <span className="text-xs font-semibold" style={{ color: LIFECYCLE_COLORS[s] }}>
                  {lifecycleLabel(intl, s)}
                </span>
                <TimeAgo date={u.createdAt} className="text-[11px] text-muted-foreground" />
              </div>
              <p className="text-sm text-foreground/90 mt-1 whitespace-pre-wrap" dir="auto">
                {u.body}
              </p>
              {isPublishRow && emailed && (
                <span className="inline-flex items-center gap-1.5 mt-2 rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
                  <EnvelopeIcon className="h-3 w-3" />
                  {typeof incident.notifiedSubscriberCount === 'number' &&
                  incident.notifiedSubscriberCount > 0
                    ? intl.formatMessage(
                        {
                          id: 'admin.status.incidentEditor.publishedEmailed',
                          defaultMessage:
                            'Published · emailed ~{count, plural, one {# subscriber} other {# subscribers}}',
                        },
                        { count: incident.notifiedSubscriberCount }
                      )
                    : intl.formatMessage({
                        id: 'admin.status.incidentEditor.published',
                        defaultMessage: 'Published',
                      })}
                </span>
              )}
              {isPublishRow && !incident.notifySubscribers && !incident.backfilled && (
                <span className="inline-flex items-center gap-1.5 mt-2 rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
                  <FormattedMessage
                    id="admin.status.incidentEditor.publishedSubscribersNotEmailed"
                    defaultMessage="Published · subscribers not emailed"
                  />
                </span>
              )}
              {!isPublishRow && u.notifiedAt && (
                <span className="inline-flex items-center gap-1.5 mt-2 rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
                  <EnvelopeIcon className="h-3 w-3" />
                  <FormattedMessage
                    id="admin.status.incidentEditor.emailedSubscribers"
                    defaultMessage="Emailed subscribers"
                  />
                </span>
              )}
              {isPublishRow && incident.backfilled && (
                <span className="inline-flex items-center gap-1.5 mt-2 rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
                  <FormattedMessage
                    id="admin.status.incidentEditor.backfilledNoEmailsSent"
                    defaultMessage="Backfilled · no emails sent"
                  />
                </span>
              )}
            </div>
          </div>
        )
      })}
    </div>
  )
}

// ─── URL-modal wrapper ──────────────────────────────────────────────────

export function StatusIncidentModal({
  incidentId: urlIncidentId,
}: {
  incidentId: string | undefined
}) {
  const intl = useIntl()
  const { open, validatedId, close } = useUrlModal<StatusIncidentId>({
    urlId: urlIncidentId,
    idPrefix: 'status_incident',
    searchParam: 'incident',
  })

  // An id that isn't an incident id at all is as missing as an unknown one:
  // say so, rather than opening an empty shell.
  return (
    <UrlModalShell
      open={open}
      onOpenChange={(o) => !o && close()}
      srTitle={intl.formatMessage({
        id: 'admin.status.incidentEditor.srTitle',
        defaultMessage: 'Status incident',
      })}
      hasValidId={open}
    >
      {validatedId ? (
        <StatusIncidentEditorContent incidentId={validatedId} onClose={close} />
      ) : (
        <IncidentNotFound onClose={close} />
      )}
    </UrlModalShell>
  )
}
