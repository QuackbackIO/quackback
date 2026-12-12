/**
 * The incident editor's pieces, which the incident page is built from:
 * `useIncidentEditor` holds the state (details that autosave, debounced, and
 * the update being written), `IncidentComposer` is the status picker and the
 * update box with its one action, whose label states the change ("Set to
 * Monitoring", or "Post update" when the status stays), and
 * `IncidentDetailsFields` the details.
 *
 * Separation rule: details autosave; only Post update posts. Posting is the
 * sole public, timeline-visible act.
 */
import { FormattedMessage, useIntl, type IntlShape } from 'react-intl'
import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { EnvelopeIcon } from '@heroicons/react/24/outline'
import type { StatusIncidentId } from '@quackback/ids'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { Checkbox } from '@/components/ui/checkbox'
import { cn } from '@/lib/shared/utils'
import { writtenName } from './written-parts'
import { DateTimePicker } from '@/components/ui/datetime-picker'
import { useKeyboardSubmit } from '@/lib/client/hooks/use-keyboard-submit'
import { useDebouncedSave } from '@/lib/client/hooks/use-debounced-save'
import { StatusSelect } from '@/components/shared/sidebar-primitives'
import {
  statusComponentQueries,
  statusKeys,
  type StatusComponentChoices,
  type StatusIncidentAdminDetail,
} from '@/lib/client/queries/status'
import { useUpdateStatusIncident, usePostStatusIncidentUpdate } from '@/lib/client/mutations/status'
import { defaultNotifyOnUpdate } from '@/lib/shared/status-update-notify'
import {
  AddAffectedService,
  AffectedServicesList,
  TemplatePickerButton,
  type AffectedRow,
} from './status-incident-fields'
import { StatusLifecycleStepper } from './status-lifecycle-stepper'
import {
  IMPACT_COLORS,
  impactLabel,
  lifecycleLabel,
  isTerminalLifecycle,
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

/** React Query's refetch: a failed one keeps the copy it had, with `isError` set. */
export type RefetchIncident = () => Promise<
  { data?: StatusIncidentAdminDetail | null; isError?: boolean } | undefined
>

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

/** The names of the services the details list, leaving out any not known. */
function affectedNames(
  details: DetailsState,
  incident: StatusIncidentAdminDetail,
  choices: StatusComponentChoices | undefined
): string[] {
  const names = new Map<string, string>([
    ...incident.affectedComponents.map((c): [string, string] => [c.componentId, c.name]),
    ...choiceNames(choices),
  ])
  return details.affected.flatMap((a) => names.get(a.componentId) ?? [])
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

// ─── State ──────────────────────────────────────────────────────────────

/**
 * The editor for one loaded incident. Render it keyed by the incident's id:
 * the details and the stage are taken from the incident once, so another
 * incident's must never be saved onto this one.
 */
export function useIncidentEditor({
  incident,
  refetch,
  suggestedUpdates,
  onPosted,
}: {
  incident: StatusIncidentAdminDetail
  /** Reload the incident (a failed save may have failed on a deleted service). */
  refetch: RefetchIncident
  /** The message each status starts with when it is picked. */
  suggestedUpdates?: Partial<Record<string, string>>
  onPosted?: () => void
}) {
  const intl = useIntl()
  const incidentId = incident.id as StatusIncidentId
  const updateMutation = useUpdateStatusIncident()
  const postMutation = usePostStatusIncidentUpdate()

  // ── Details: taken from the incident once, then autosaved (debounced) ──
  const [details, setDetails] = useState<DetailsState>(() => detailsFromIncident(incident))
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved' | 'failed'>('idle')

  // ── Composer ──
  // The status someone picked; null leaves it as it is, so an untouched page
  // follows the incident when the scheduler or a teammate moves it.
  const [pick, setPick] = useState<StatusIncidentLifecycle | null>(null)
  const currentStatus = incident.status as StatusIncidentLifecycle
  const target = pick ?? currentStatus
  const [body, setBody] = useState('')
  // The suggested message in the box, to tell it from words someone wrote.
  const [suggestion, setSuggestion] = useState('')
  // The incident reached the picked status on its own: nothing is picked any
  // more, and the message suggested for getting there has no use.
  if (pick !== null && pick === currentStatus) {
    setPick(null)
    if (body === suggestion) setBody('')
    setSuggestion('')
  }
  const [restore, setRestore] = useState(true)
  // "Notify subscribers" as the poster set it; null follows the default for
  // the stage being posted, and picking another stage goes back to it.
  const [notifyChoice, setNotifyChoice] = useState<boolean | null>(null)
  // Provenance: the template the composer inserted, if any. Rides along with
  // the posted update even if the operator rewrites the inserted text.
  const [templateId, setTemplateId] = useState<string | null>(null)

  // A title changed elsewhere shows here too, unless this one was edited.
  const [serverTitle, setServerTitle] = useState(incident.title)
  if (incident.title !== serverTitle) {
    setServerTitle(incident.title)
    setDetails((prev) => (prev.title === serverTitle ? { ...prev, title: incident.title } : prev))
  }

  // ── Services deleted while the page is open ──
  // The server leaves a deleted service out of the incident (its detail and
  // every save response), but the details, taken once, would keep it ticked
  // and every autosave would send it again only to be dropped. When the
  // server's copy loses a service the details still have, take it out of the
  // details too and say so. This is a sync, not an edit: nothing saves.
  const [removedNotice, setRemovedNotice] = useState<string | null>(null)
  const { data: serviceChoices } = useQuery(statusComponentQueries.choices())
  const queryClient = useQueryClient()
  const serviceNames = useRef(new Map<string, string>())
  useEffect(() => {
    for (const c of incident.affectedComponents) serviceNames.current.set(c.componentId, c.name)
  }, [incident])
  useEffect(() => {
    for (const [id, name] of choiceNames(serviceChoices)) serviceNames.current.set(id, name)
  }, [serviceChoices])

  function dropDeletedServices(ids: string[]) {
    if (ids.length === 0) return
    const gone = new Set(ids)
    setDetails((prev) => {
      if (!prev.affected.some((a) => gone.has(a.componentId))) return prev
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
    const linked = new Set<string>(incident.affectedComponents.map((c) => c.componentId))
    const before = linkedOnServer.current
    linkedOnServer.current = linked
    if (!before) return
    dropDeletedServices(
      details.affected.map((a) => a.componentId).filter((id) => before.has(id) && !linked.has(id))
    )
    // Only a change in the server's copy can drop a service.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [incident])

  const { mutateAsync: saveDetailsAsync } = updateMutation
  /** False when the save failed (and said so); true when it saved, or when
   *  the details are incomplete and the fields say they aren't saved. */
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
      // one ticked since the page loaded.
      const linked = new Set<string>(saved.affectedComponents.map((c) => c.componentId))
      dropDeletedServices(next.affected.map((a) => a.componentId).filter((id) => !linked.has(id)))
      setSaveState('saved')
      return true
    } catch (error) {
      setSaveState('failed')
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

  // Saves sent and not answered yet. Posting waits for them (see post).
  const inFlightSaves = useRef(new Set<Promise<boolean>>())
  // Debounced autosave with flush-on-unmount (shared hook; same mechanism
  // as the status settings page's text fields).
  const detailsSave = useDebouncedSave<DetailsState>((next) => {
    const saving = flushSave(next, incident.kind)
    inFlightSaves.current.add(saving)
    void saving.finally(() => inFlightSaves.current.delete(saving))
  }, 800)

  function patchDetails(patch: Partial<DetailsState>) {
    if (patch.affected) setRemovedNotice(null)
    setDetails((prev) => {
      const next = { ...prev, ...patch }
      detailsSave.queue(next)
      return next
    })
  }

  // ── Post update ──
  const terminal = isTerminalLifecycle(target)
  const notify =
    notifyChoice ??
    defaultNotifyOnUpdate({
      kind: incident.kind,
      fromStatus: incident.status,
      toStatus: target,
      backfilled: incident.backfilled,
      publishEmailed: incident.notifySubscribers,
    })

  function setTarget(stage: StatusIncidentLifecycle) {
    if (stage === target) return
    setNotifyChoice(null)
    setPick(stage === currentStatus ? null : stage)
    // Words someone wrote stay; an empty box, or the last suggestion, gives way.
    if (body.trim() && body !== suggestion) return
    const next = stage === currentStatus ? '' : (suggestedUpdates?.[stage] ?? '')
    setBody(next)
    setSuggestion(next)
    setTemplateId(null)
  }

  function insertTemplate(template: { id: string; body: string }) {
    setBody((b) => (b.trim() && b !== suggestion ? `${b}\n\n${template.body}` : template.body))
    setTemplateId(template.id)
  }

  // The details as last rendered, for post to read after its awaits.
  const detailsRef = useRef(details)
  detailsRef.current = details

  const posting = useRef(false)
  // From the click, not from the request: the saves and the read before it count.
  const [isPosting, setIsPosting] = useState(false)
  async function post() {
    if (!body.trim() || postMutation.isPending || posting.current) return
    posting.current = true
    setIsPosting(true)
    const sent = body
    try {
      // A details edit still waiting out its debounce was made before this
      // post. Save it now, and let any save already sent finish, so neither
      // lands after the post and writes the window as it was before the
      // transition (its start, or automation the post switched off) back.
      // If one fails, don't post: the post would act on the details as the
      // server still has them. The failed save has said so, and the update
      // stays in the composer to post again.
      detailsSave.flush()
      const saved = await Promise.all(inFlightSaves.current)
      if (saved.includes(false)) return
      // With no status picked the update keeps the status, so read it now: the
      // page's copy may predate an automatic start or finish, and posting the
      // old status would undo it.
      let status = target
      if (pick === null) {
        const fresh = await refetch()
        if (fresh?.isError) throw new Error('The current status could not be read')
        status = (fresh?.data?.status as StatusIncidentLifecycle | undefined) ?? currentStatus
      }
      const sentWindow = windowFields(detailsRef.current)
      const posted = await postMutation.mutateAsync({
        id: incidentId,
        status,
        body: sent.trim(),
        skipRestore: isTerminalLifecycle(status) ? !restore : undefined,
        // A logged past incident never emails, so it has no choice to send.
        ...(incident.backfilled ? {} : { notifySubscribers: notify }),
        ...(templateId ? { templateId } : {}),
      })
      // Reopening or moving a window back can switch its automation off
      // server-side. Take the server's window into the details, or the next
      // autosave would write stale values back; that includes a save queued
      // by an edit made while the post was in flight. A window field the
      // operator changed during the post keeps their value instead, and is
      // saved on top of the post.
      if (posted.kind === 'maintenance') {
        const postedWindow: WindowFields = {
          scheduledStart: posted.scheduledStartAt ? new Date(posted.scheduledStartAt) : undefined,
          scheduledEnd: posted.scheduledEndAt ? new Date(posted.scheduledEndAt) : undefined,
          autoStart: posted.autoStart,
          autoComplete: posted.autoComplete,
        }
        setDetails((prev) => {
          const { next, edited } = mergePostedWindow(prev, sentWindow, postedWindow)
          if (edited || detailsSave.hasPending()) detailsSave.queue(next)
          return next
        })
      }
      // Words typed while it posted belong to the next update.
      setBody((b) => (b === sent ? '' : b))
      setSuggestion('')
      setRestore(true)
      setNotifyChoice(null)
      setTemplateId(null)
      setPick(null)
      onPosted?.()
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
      setIsPosting(false)
    }
  }

  return {
    incident,
    details,
    patchDetails,
    saveState,
    removedNotice,
    currentStatus,
    target,
    setTarget,
    terminal,
    body,
    setBody,
    restore,
    setRestore,
    notify,
    setNotifyChoice,
    insertTemplate,
    /** The affected services' names, in the order shown. */
    affectedNames: affectedNames(details, incident, serviceChoices),
    post,
    isPosting: isPosting || postMutation.isPending,
  }
}

export type IncidentEditor = ReturnType<typeof useIncidentEditor>

/** A checkbox line in the update box; a full-height row on a phone. */
const OPTION =
  'flex cursor-pointer items-center gap-2 text-xs text-muted-foreground max-sm:min-h-11 max-sm:gap-3 max-sm:text-sm max-sm:text-foreground'

function submitLabel(intl: IntlShape, editor: IncidentEditor): string {
  const { target, currentStatus } = editor
  if (editor.isPosting) {
    return intl.formatMessage({
      id: 'admin.status.incidentEditor.posting',
      defaultMessage: 'Posting…',
    })
  }
  if (target === currentStatus) {
    return intl.formatMessage({
      id: 'admin.status.incidentEditor.postUpdate',
      defaultMessage: 'Post update',
    })
  }
  if (target === 'resolved') {
    return intl.formatMessage({
      id: 'admin.status.incidentEditor.resolveIncident',
      defaultMessage: 'Resolve incident',
    })
  }
  if (target === 'completed') {
    return intl.formatMessage({
      id: 'admin.status.incidentEditor.completeMaintenance',
      defaultMessage: 'Complete maintenance',
    })
  }
  if (isTerminalLifecycle(currentStatus)) {
    return intl.formatMessage(
      {
        id: 'admin.status.incidentEditor.reopenAs',
        defaultMessage: 'Reopen as {stage}',
      },
      { stage: lifecycleLabel(intl, target) }
    )
  }
  return intl.formatMessage(
    {
      id: 'admin.status.incidentEditor.setTo',
      defaultMessage: 'Set to {stage}',
    },
    { stage: lifecycleLabel(intl, target) }
  )
}

// ─── Composer ───────────────────────────────────────────────────────────

/** Naming more services than this makes the line too long to read. */
const MAX_NAMED_SERVICES = 2

function restoreLabel(intl: IntlShape, editor: IncidentEditor): ReactNode {
  const names = editor.affectedNames
  if (names.length > 0 && names.length <= MAX_NAMED_SERVICES) {
    return intl.formatMessage(
      {
        id: 'admin.status.incidentEditor.restoreNamed',
        defaultMessage: 'Restore {names} to operational',
      },
      { names: intl.formatList(names.map(writtenName), { type: 'conjunction' }) }
    )
  }
  return intl.formatMessage({
    id: 'admin.status.incidentEditor.restoreAffectedServicesTo',
    defaultMessage: 'Restore affected services to operational',
  })
}

/**
 * The status picker and the update box, with the page's one primary action.
 * On a phone the box runs edge to edge and the action stays at the bottom of
 * the screen.
 */
export function IncidentComposer({ editor }: { editor: IncidentEditor }) {
  const intl = useIntl()
  const { incident } = editor
  const handleKeyDown = useKeyboardSubmit(() => void editor.post())

  // One line, and only when the email is not what the box suggests.
  const emailNote = incident.backfilled
    ? intl.formatMessage({
        id: 'admin.status.incidentEditor.backfilledIncidentSubscribersWere',
        defaultMessage: 'Backfilled incident: subscribers were never emailed.',
      })
    : !incident.notifySubscribers
      ? intl.formatMessage({
          id: 'admin.status.incidentEditor.publishedSubscribersNotEmailed',
          defaultMessage: 'Published · subscribers not emailed',
        })
      : null

  return (
    <div onKeyDown={handleKeyDown}>
      <div className="flex flex-col max-sm:-mx-5 max-sm:border-b max-sm:border-border/60 sm:overflow-hidden sm:rounded-lg sm:border sm:border-border/60 sm:bg-card has-[textarea:focus]:border-ring sm:has-[textarea:focus]:shadow-[0_0_0_1px_var(--ring)]">
        <StatusLifecycleStepper
          kind={incident.kind}
          current={editor.currentStatus}
          target={editor.target}
          onSelect={editor.setTarget}
          disabled={editor.isPosting}
          // A logged past incident stays history; the server refuses a reopen.
          canReopen={!incident.backfilled}
          className="border-y border-[color-mix(in_srgb,var(--foreground)_18%,var(--card))] sm:m-3 sm:mb-0 sm:rounded-md sm:border"
        />
        <Textarea
          dir="auto"
          // The box around it shows focus.
          data-bare-field
          aria-label={intl.formatMessage({
            id: 'admin.status.incidents.message',
            defaultMessage: 'Message',
          })}
          value={editor.body}
          onChange={(e) => editor.setBody(e.target.value)}
          placeholder={intl.formatMessage({
            id: 'admin.status.incidentEditor.whatsTheLatestThis',
            defaultMessage: "What's the latest? This appears on the public status page.",
          })}
          className="min-h-24 resize-y sm:order-2 rounded-none border-0 bg-transparent px-5 max-sm:resize-none py-3 focus-visible:ring-0 max-sm:text-base sm:px-3.5 dark:bg-transparent"
        />
        {editor.terminal && (
          <label className={cn(OPTION, 'max-sm:px-5 sm:order-1 sm:px-3.5 sm:pt-3')}>
            <Checkbox
              checked={editor.restore}
              onCheckedChange={(c) => editor.setRestore(c === true)}
              data-in-label
            />
            <span>{restoreLabel(intl, editor)}</span>
          </label>
        )}
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 max-sm:pb-2 sm:order-3 sm:border-t sm:border-border/40 sm:bg-muted/30 sm:px-3 sm:py-2">
          {!incident.backfilled && (
            <label className={cn(OPTION, 'max-sm:w-full max-sm:px-5 sm:order-2 sm:ms-auto')}>
              <Checkbox
                checked={editor.notify}
                onCheckedChange={(c) => editor.setNotifyChoice(c === true)}
                data-in-label
              />
              <FormattedMessage
                id="admin.status.incidentEditor.notifySubscribers"
                defaultMessage="Notify subscribers"
              />
            </label>
          )}
          <div
            data-update-actions=""
            className="max-sm:fixed max-sm:inset-x-0 max-sm:bottom-0 max-sm:z-40 max-sm:flex max-sm:items-center max-sm:gap-2 max-sm:border-t max-sm:border-border max-sm:bg-background max-sm:px-4 max-sm:pt-2.5 max-sm:pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:contents"
          >
            <TemplatePickerButton
              label={intl.formatMessage({
                id: 'admin.status.incidentEditor.insertTemplate',
                defaultMessage: 'Insert template',
              })}
              onApply={editor.insertTemplate}
              className="max-sm:size-12 max-sm:shrink-0 max-sm:justify-center max-sm:p-0 max-sm:[&_svg]:size-5.5 sm:order-1"
              labelClassName="max-sm:sr-only"
            />
            <Button
              type="button"
              size="sm"
              className={cn(
                'max-sm:h-12 max-sm:min-w-0 max-sm:flex-1 max-sm:text-[15px] sm:order-3',
                incident.backfilled && 'sm:ms-auto'
              )}
              disabled={!editor.body.trim() || editor.isPosting}
              onClick={() => void editor.post()}
            >
              {submitLabel(intl, editor)}
            </Button>
          </div>
        </div>
      </div>
      {emailNote && (
        <p
          data-email-note=""
          className="mt-2 flex items-center gap-1.5 text-xs text-muted-foreground"
        >
          <EnvelopeIcon className="size-3.5 shrink-0" aria-hidden="true" />
          {emailNote}
        </p>
      )}
    </div>
  )
}

// ─── Details ────────────────────────────────────────────────────────────

/** A details section; `children` may take the heading's id, to name its controls. */
function SideSection({
  label,
  action,
  children,
}: {
  label: string
  action?: ReactNode
  children: ReactNode | ((labelId: string) => ReactNode)
}) {
  const labelId = useId()
  return (
    <section className="space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <h2 id={labelId} className="text-xs font-semibold text-muted-foreground">
          {label}
        </h2>
        {action}
      </div>
      {typeof children === 'function' ? children(labelId) : children}
    </section>
  )
}

/**
 * The incident's details, each saved as it changes: Impact (or a maintenance
 * window's times), Affected services, then `children`.
 */
export function IncidentDetailsFields({
  editor,
  children,
}: {
  editor: IncidentEditor
  children?: ReactNode
}) {
  const intl = useIntl()
  const { incident, details, patchDetails: onPatch } = editor

  return (
    <>
      {incident.kind === 'incident' && (
        <SideSection
          label={intl.formatMessage({
            id: 'admin.status.incidentEditor.impact',
            defaultMessage: 'Impact',
          })}
        >
          {(labelId) =>
            details.impactOverride ? (
              <div className="space-y-1" role="group" aria-labelledby={labelId}>
                <StatusSelect
                  value={details.impact}
                  options={impactPinOptions(intl)}
                  onChange={(v) => onPatch({ impact: v as StatusIncidentImpact })}
                />
                <p className="text-xs text-muted-foreground">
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
              <div className="space-y-0.5">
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
                <button
                  type="button"
                  className="text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground"
                  onClick={() => onPatch({ impactOverride: true })}
                >
                  <FormattedMessage
                    id="admin.status.incidentEditor.pinADifferentImpact"
                    defaultMessage="Pin a different impact"
                  />
                </button>
              </div>
            )
          }
        </SideSection>
      )}

      {incident.kind === 'maintenance' && (
        <SideSection
          label={intl.formatMessage({
            id: 'admin.status.maintenance.schedule',
            defaultMessage: 'Schedule',
          })}
        >
          {(labelId) => (
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <Label id={`${labelId}-start`} className="text-xs text-muted-foreground">
                  <FormattedMessage id="admin.status.incidentEditor.start" defaultMessage="Start" />
                </Label>
                <div
                  role="group"
                  aria-labelledby={`${labelId} ${labelId}-start`}
                  className="min-w-0"
                >
                  <DateTimePicker
                    value={details.scheduledStart}
                    onChange={(d) => onPatch({ scheduledStart: d })}
                    className="w-auto sm:h-8 sm:px-2.5 sm:text-xs"
                  />
                </div>
              </div>
              <div className="flex items-center justify-between gap-2">
                <Label id={`${labelId}-end`} className="text-xs text-muted-foreground">
                  <FormattedMessage id="admin.status.incidentEditor.end" defaultMessage="End" />
                </Label>
                <div role="group" aria-labelledby={`${labelId} ${labelId}-end`} className="min-w-0">
                  <DateTimePicker
                    value={details.scheduledEnd}
                    onChange={(d) => onPatch({ scheduledEnd: d })}
                    className="w-auto sm:h-8 sm:px-2.5 sm:text-xs"
                  />
                </div>
              </div>
              {!windowInOrder(details) && (
                <p className="text-xs text-destructive">
                  <FormattedMessage
                    id="admin.status.incidentEditor.theEndMustBe"
                    defaultMessage="The end must be after the start. Changes are not saved until it is."
                  />
                </p>
              )}
              <label className="flex items-center justify-between gap-2 text-xs text-muted-foreground max-sm:min-h-11 max-sm:text-sm">
                <FormattedMessage
                  id="admin.status.incidentEditor.autoStartAtScheduled"
                  defaultMessage="Auto-start at scheduled time"
                />
                <Switch
                  checked={details.autoStart}
                  onCheckedChange={(c) => onPatch({ autoStart: c })}
                />
              </label>
              <label className="flex items-center justify-between gap-2 text-xs text-muted-foreground max-sm:min-h-11 max-sm:text-sm">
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
          )}
        </SideSection>
      )}

      <SideSection
        label={intl.formatMessage({
          id: 'admin.status.incidentEditor.affectedServices',
          defaultMessage: 'Affected services',
        })}
        action={
          <AddAffectedService
            kind={incident.kind}
            value={details.affected}
            onChange={(next) => onPatch({ affected: next })}
          />
        }
      >
        <AffectedServicesList
          kind={incident.kind}
          linked={incident.affectedComponents}
          value={details.affected}
          onChange={(next) => onPatch({ affected: next })}
        />
        {editor.removedNotice && (
          <p role="status" className="text-xs text-muted-foreground">
            {editor.removedNotice}
          </p>
        )}
        {details.affected.length === 0 && (
          <p className="text-xs text-destructive">
            <FormattedMessage
              id="admin.status.incidentEditor.selectAtLeastOne"
              defaultMessage="Select at least one service. Changes are not saved until one is selected."
            />
          </p>
        )}
      </SideSection>

      {children}
    </>
  )
}

/** What saving the details came to, once there is something to say. */
export function DetailsSaveState({ editor }: { editor: IncidentEditor }) {
  const intl = useIntl()
  const saving = editor.saveState === 'saving'
  return (
    <span role="status" className="text-xs text-muted-foreground">
      {editor.saveState === 'idle' || editor.saveState === 'failed'
        ? null
        : saving
          ? intl.formatMessage({
              id: 'admin.status.incidentEditor.saving',
              defaultMessage: 'Saving…',
            })
          : intl.formatMessage({
              id: 'admin.status.incidentEditor.saved',
              defaultMessage: 'Saved',
            })}
    </span>
  )
}

/** The title's input, saved as it changes, with the reason when it cannot be. */
export function IncidentTitleInput({
  editor,
  autoFocus,
  onDone,
  className,
}: {
  editor: IncidentEditor
  autoFocus?: boolean
  /** Enter or leaving the field, while it holds a title; Escape puts the old one back first. */
  onDone?: (by: 'key' | 'blur') => void
  className?: string
}) {
  const intl = useIntl()
  const before = useRef(editor.details.title)
  const empty = editor.details.title.trim().length === 0
  return (
    <div className="min-w-0 flex-1 space-y-1">
      <Input
        dir="auto"
        aria-label={intl.formatMessage({
          id: 'admin.status.incidentEditor.title',
          defaultMessage: 'Title',
        })}
        aria-invalid={empty}
        // Opened by a click on the pencil, so the caret belongs here.
        autoFocus={autoFocus}
        value={editor.details.title}
        onChange={(e) => editor.patchDetails({ title: e.target.value })}
        onBlur={() => {
          if (!empty) onDone?.('blur')
        }}
        onKeyDown={(e) => {
          if (!onDone || e.nativeEvent.isComposing) return
          if (e.key === 'Escape') {
            e.preventDefault()
            if (editor.details.title !== before.current) {
              editor.patchDetails({ title: before.current })
            }
            onDone('key')
          } else if (e.key === 'Enter') {
            e.preventDefault()
            if (!empty) onDone('key')
          }
        }}
        className={className}
      />
      {empty && (
        <p className="text-xs text-destructive">
          <FormattedMessage
            id="admin.status.incidentEditor.addATitleChanges"
            defaultMessage="Add a title. Changes are not saved without one."
          />
        </p>
      )}
    </div>
  )
}
