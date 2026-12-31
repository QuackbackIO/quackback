/**
 * The maintenance window editor, new or existing. The title comes first,
 * then the public choice: Post on status page, with the message to visitors
 * and a preview of what they will see. Then the schedule (repeat, date,
 * start time, timezone, duration) on one grid with the next occurrence
 * spelled out, and the monitors it holds, each with the name visitors read.
 * Pause and Delete sit in the header; Save changes (Schedule maintenance on
 * a new window) at the end.
 */
import { useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useHydrated, useNavigate } from '@tanstack/react-router'
import { useIntl } from 'react-intl'
import { CalendarIcon, MagnifyingGlassIcon } from '@heroicons/react/16/solid'
import { Button } from '@/components/ui/button'
import { Written } from '@/components/shared/written'
import { writtenName } from '../written-parts'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { Skeleton } from '@/components/ui/skeleton'
import { Combobox } from '@/components/ui/combobox'
import { PageHeader } from '@/components/shared/page-header'
import { ConfirmDialog } from '@/components/shared/confirm-dialog'
import { cn } from '@/lib/shared/utils'
import { IMPACT_STYLE } from '@/components/portal/status/status-colors'
import { toastError } from '@/lib/client/error-notice'
import {
  statusComponentQueries,
  statusMaintenanceQueries,
  type StatusMaintenanceWindow,
} from '@/lib/client/queries/status'
import {
  useCreateStatusMaintenanceWindow,
  useDeleteStatusMaintenanceWindow,
  useSetStatusMaintenanceWindowPaused,
  useUpdateStatusMaintenanceWindow,
} from '@/lib/client/mutations/status'
import {
  nextOccurrence,
  scheduleProblem,
  type MaintenanceRepeat,
} from '@/lib/shared/status-maintenance-schedule'
import { StatusNoAccess, useStatusAccess } from '../status-access'
import { occurrenceRange, repeatSummary, thenSummary, weekdayName } from './maintenance-labels'

interface Values {
  title: string
  message: string
  componentIds: string[]
  postOnStatusPage: boolean
  startsOn: string
  startTime: string
  timezone: string
  duration: string
  repeat: MaintenanceRepeat
  repeatDays: number[]
}

/** IANA zones, with UTC first: some runtimes leave it out of the list. */
const TIME_ZONES: string[] = (() => {
  try {
    return ['UTC', ...Intl.supportedValuesOf('timeZone').filter((tz) => tz !== 'UTC')]
  } catch {
    return ['UTC']
  }
})()

function browserTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
  } catch {
    return 'UTC'
  }
}

function blankValues(): Values {
  const tomorrow = new Date(Date.now() + 24 * 60 * 60 * 1000)
  const pad = (n: number) => String(n).padStart(2, '0')
  return {
    title: '',
    message: '',
    componentIds: [],
    postOnStatusPage: true,
    startsOn: `${tomorrow.getFullYear()}-${pad(tomorrow.getMonth() + 1)}-${pad(tomorrow.getDate())}`,
    startTime: '02:00',
    timezone: browserTimeZone(),
    duration: '30',
    repeat: 'none',
    repeatDays: [],
  }
}

function valuesOf(w: StatusMaintenanceWindow): Values {
  return {
    title: w.title,
    message: w.message,
    componentIds: w.componentIds,
    postOnStatusPage: w.postOnStatusPage,
    startsOn: w.startsOn,
    startTime: w.startTime,
    timezone: w.timezone,
    duration: String(w.durationMinutes),
    repeat: w.repeat,
    repeatDays: w.repeatDays,
  }
}

function scheduleOf(v: Values) {
  return {
    startsOn: v.startsOn,
    startTime: v.startTime,
    timezone: v.timezone,
    durationMinutes: Number(v.duration),
    repeat: v.repeat,
    repeatDays: v.repeat === 'weekly' ? v.repeatDays : [],
  }
}

export function MaintenanceWindowPage({ windowId }: { windowId: string | null }) {
  const intl = useIntl()
  const access = useStatusAccess()
  const detail = useQuery({
    ...statusMaintenanceQueries.detail(windowId ?? ''),
    enabled: !!windowId && access.canPublish,
  })
  // A new window starts in the viewer's own zone and date, read once the page
  // has hydrated so the server render never guesses them.
  const hydrated = useHydrated()
  if (!access.canPublish) return <StatusNoAccess view="maintenance" />
  if ((windowId && detail.isLoading) || (!windowId && !hydrated)) {
    return (
      <div className="max-w-3xl w-full px-6 pt-4">
        <Skeleton className="h-64 w-full" />
      </div>
    )
  }
  if (windowId && !detail.data) {
    return (
      <div className="max-w-3xl w-full px-6 pt-6 text-sm text-muted-foreground">
        {intl.formatMessage({
          id: 'admin.status.maintenance.notFound',
          defaultMessage: 'This maintenance window no longer exists.',
        })}
      </div>
    )
  }
  return <MaintenanceWindowEditor key={windowId ?? 'new'} original={detail.data ?? null} />
}

function MaintenanceWindowEditor({ original }: { original: StatusMaintenanceWindow | null }) {
  const intl = useIntl()
  const navigate = useNavigate()
  const [values, setValues] = useState<Values>(() =>
    original ? valuesOf(original) : blankValues()
  )
  const [submitted, setSubmitted] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const create = useCreateStatusMaintenanceWindow()
  const update = useUpdateStatusMaintenanceWindow()
  const pause = useSetStatusMaintenanceWindowPaused()
  const remove = useDeleteStatusMaintenanceWindow()
  const { data: choices } = useQuery(statusComponentQueries.choices())

  const set = <K extends keyof Values>(key: K, value: Values[K]) =>
    setValues((v) => ({ ...v, [key]: value }))

  const monitors = useMemo(
    () => (choices ? [...choices.groups.flatMap((g) => g.components), ...choices.ungrouped] : []),
    [choices]
  )
  const byId = useMemo(
    () => new Map<string, MonitorChoice>(monitors.map((m) => [m.id, m])),
    [monitors]
  )
  const chosen = values.componentIds
    .map((id) => byId.get(id))
    .filter((m): m is NonNullable<typeof m> => !!m)

  const schedule = scheduleOf(values)
  const problem = scheduleProblem(schedule)
  const next = problem ? null : nextOccurrence(schedule, new Date())
  const errors = {
    title: !values.title.trim()
      ? intl.formatMessage({
          id: 'admin.status.maintenance.error.title',
          defaultMessage: 'Add a title',
        })
      : null,
    message:
      values.postOnStatusPage && !values.message.trim()
        ? intl.formatMessage({
            id: 'admin.status.maintenance.error.message',
            defaultMessage: 'Add a message to visitors, or turn off Post on status page',
          })
        : null,
    schedule: problem
      ? intl.formatMessage({
          id: 'admin.status.maintenance.error.schedule',
          defaultMessage: 'Check the date, start time and duration',
        })
      : !next
        ? intl.formatMessage({
            id: 'admin.status.maintenance.error.past',
            defaultMessage: 'This window ends in the past. Choose a later date or time.',
          })
        : null,
    monitors:
      values.componentIds.length === 0
        ? intl.formatMessage({
            id: 'admin.status.maintenance.error.monitors',
            defaultMessage: 'Add at least one monitor',
          })
        : null,
  }
  const valid = Object.values(errors).every((e) => e === null)
  const shown = (key: keyof typeof errors) => (submitted ? errors[key] : null)

  const saveFailed = intl.formatMessage({
    id: 'admin.status.maintenance.saveFailed',
    defaultMessage: 'The window could not be saved',
  })

  async function save(e: React.FormEvent) {
    e.preventDefault()
    setSubmitted(true)
    if (!valid) return
    const payload = {
      title: values.title.trim(),
      message: values.message.trim(),
      componentIds: values.componentIds,
      postOnStatusPage: values.postOnStatusPage,
      ...schedule,
    }
    try {
      if (original) await update.mutateAsync({ id: original.id, ...payload })
      else await create.mutateAsync(payload)
      void navigate({ to: '/admin/status', search: { view: 'maintenance' } })
    } catch (error) {
      toastError(error, saveFailed)
    }
  }

  const repeatOptions: { value: MaintenanceRepeat; label: string }[] = [
    {
      value: 'none',
      label: intl.formatMessage({
        id: 'admin.status.maintenance.repeat.none',
        defaultMessage: "Don't repeat",
      }),
    },
    {
      value: 'daily',
      label: intl.formatMessage({
        id: 'admin.status.maintenance.repeat.daily',
        defaultMessage: 'Every day',
      }),
    },
    {
      value: 'weekly',
      label: intl.formatMessage({
        id: 'admin.status.maintenance.repeat.weekly',
        defaultMessage: 'Every week',
      }),
    },
    {
      value: 'monthly',
      label: intl.formatMessage({
        id: 'admin.status.maintenance.repeat.monthly',
        defaultMessage: 'Every month',
      }),
    },
  ]
  const zoneOptions = (
    TIME_ZONES.includes(values.timezone) ? TIME_ZONES : [values.timezone, ...TIME_ZONES]
  ).map((tz) => ({ value: tz, label: tz.replace(/_/g, ' ') }))

  const heading = original
    ? original.title
    : intl.formatMessage({
        id: 'admin.status.maintenance.scheduleButton',
        defaultMessage: 'Schedule maintenance',
      })
  const saving = create.isPending || update.isPending

  return (
    <form
      onSubmit={save}
      noValidate
      className="max-w-3xl w-full flex flex-col gap-5 px-6 pt-4 pb-10"
    >
      <PageHeader
        title={heading}
        crumbs={[
          {
            label: intl.formatMessage({
              id: 'admin.status.maintenance.title',
              defaultMessage: 'Maintenance',
            }),
            to: '/admin/status',
            search: { view: 'maintenance' },
          },
        ]}
        actions={
          original && (
            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={pause.isPending}
                onClick={() =>
                  pause.mutate(
                    { id: original.id, paused: !original.pausedAt },
                    { onError: (error) => toastError(error, saveFailed) }
                  )
                }
              >
                {original.pausedAt
                  ? intl.formatMessage({
                      id: 'admin.status.maintenance.resume',
                      defaultMessage: 'Resume',
                    })
                  : intl.formatMessage({
                      id: 'admin.status.maintenance.pause',
                      defaultMessage: 'Pause',
                    })}
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setConfirmDelete(true)}
              >
                {intl.formatMessage({
                  id: 'admin.status.maintenance.delete',
                  defaultMessage: 'Delete',
                })}
              </Button>
            </div>
          )
        }
      />
      {original?.pausedAt && (
        <p className="rounded-md bg-muted px-3 py-2 text-xs text-muted-foreground">
          {intl.formatMessage({
            id: 'admin.status.maintenance.pausedNote',
            defaultMessage:
              'Paused: this window holds no checks and is not on the status page until you resume it.',
          })}
        </p>
      )}

      <section className="space-y-4 rounded-lg border border-border/60 bg-card p-4">
        <div className="space-y-1.5">
          <Label htmlFor="mw-title">
            {intl.formatMessage({
              id: 'admin.status.maintenance.titleField',
              defaultMessage: 'Title',
            })}
          </Label>
          <Input
            id="mw-title"
            dir="auto"
            value={values.title}
            maxLength={200}
            placeholder={intl.formatMessage({
              id: 'admin.status.maintenance.titlePlaceholder',
              defaultMessage: 'Weekly database patching',
            })}
            onChange={(e) => set('title', e.target.value)}
            aria-invalid={!!shown('title')}
          />
          <p className="text-xs text-muted-foreground">
            {intl.formatMessage({
              id: 'admin.status.maintenance.titleHint',
              defaultMessage: 'Visitors see this title while posting is on.',
            })}
          </p>
          {shown('title') && <p className="text-xs text-destructive">{shown('title')}</p>}
        </div>
        <div className="flex items-start justify-between gap-4">
          <div className="space-y-0.5">
            <Label htmlFor="mw-post" className="text-sm font-semibold">
              {intl.formatMessage({
                id: 'admin.status.maintenance.post',
                defaultMessage: 'Post on status page',
              })}
            </Label>
            <p className="text-xs text-muted-foreground">
              {values.postOnStatusPage
                ? intl.formatMessage({
                    id: 'admin.status.maintenance.postOn',
                    defaultMessage:
                      'Listed under Scheduled maintenance. Affected lines show Under maintenance while it runs. Subscribers are emailed once, when you first save it.',
                  })
                : intl.formatMessage({
                    id: 'admin.status.maintenance.postOff',
                    defaultMessage:
                      'Not shown to visitors. The window only silences checks and alerts.',
                  })}
            </p>
          </div>
          <Switch
            id="mw-post"
            checked={values.postOnStatusPage}
            onCheckedChange={(on) => set('postOnStatusPage', on)}
          />
        </div>
        {values.postOnStatusPage && (
          <>
            <div className="space-y-1.5">
              <Label htmlFor="mw-message">
                {intl.formatMessage({
                  id: 'admin.status.maintenance.message',
                  defaultMessage: 'Message to visitors',
                })}
              </Label>
              <Textarea
                id="mw-message"
                dir="auto"
                rows={3}
                value={values.message}
                maxLength={5000}
                onChange={(e) => set('message', e.target.value)}
                aria-invalid={!!shown('message')}
              />
              {shown('message') && <p className="text-xs text-destructive">{shown('message')}</p>}
            </div>
            <div className="space-y-1.5">
              <p className="text-xs text-muted-foreground">
                {intl.formatMessage({
                  id: 'admin.status.incidents.visitorsWillSee',
                  defaultMessage: 'What visitors will see',
                })}
              </p>
              <div className="rounded-md bg-muted/50 p-3">
                <div className="rounded-md border border-border/60 bg-background">
                  <p className="flex items-center gap-2 border-b border-border/50 px-3 py-2 text-xs font-semibold">
                    <span
                      className={cn('h-2 w-2 rounded-full', IMPACT_STYLE.maintenance.dot)}
                      aria-hidden
                    />
                    {intl.formatMessage({
                      id: 'admin.status.maintenance.preview.heading',
                      defaultMessage: 'Scheduled maintenance',
                    })}
                  </p>
                  <div className="space-y-1.5 px-3 py-2.5">
                    <p className="text-sm font-semibold">{values.title.trim() || '…'}</p>
                    {next && (
                      <p className="text-xs text-muted-foreground">
                        {[
                          occurrenceRange(intl, next, values.timezone),
                          ...(values.repeat === 'none' ? [] : [repeatSummary(intl, schedule)]),
                        ].join(' · ')}
                      </p>
                    )}
                    {values.message.trim() && (
                      <p className="text-sm whitespace-pre-line">{values.message.trim()}</p>
                    )}
                    {chosen.length > 0 && (
                      <p className="text-xs text-muted-foreground">
                        {intl.formatMessage(
                          {
                            id: 'admin.status.maintenance.preview.affects',
                            defaultMessage: 'Affects: {names}',
                          },
                          {
                            names: intl.formatList(
                              chosen.map((m) => m.publicName?.trim() || m.name),
                              { type: 'unit' }
                            ),
                          }
                        )}
                      </p>
                    )}
                  </div>
                </div>
              </div>
            </div>
          </>
        )}
      </section>

      <section className="space-y-4 rounded-lg border border-border/60 bg-card p-4">
        <h2 className="text-sm font-semibold">
          {intl.formatMessage({
            id: 'admin.status.maintenance.schedule',
            defaultMessage: 'Schedule',
          })}
        </h2>
        <div className="grid gap-3 sm:grid-cols-3">
          <div className="space-y-1.5">
            <Label>
              {intl.formatMessage({
                id: 'admin.status.maintenance.repeat',
                defaultMessage: 'Repeat',
              })}
            </Label>
            <Combobox
              value={values.repeat}
              onValueChange={(r) => set('repeat', r)}
              options={repeatOptions}
              ariaLabel={intl.formatMessage({
                id: 'admin.status.maintenance.repeat',
                defaultMessage: 'Repeat',
              })}
              className="w-full"
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="mw-date">
              {intl.formatMessage({ id: 'admin.status.maintenance.date', defaultMessage: 'Date' })}
            </Label>
            <Input
              id="mw-date"
              type="date"
              value={values.startsOn}
              onChange={(e) => set('startsOn', e.target.value)}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="mw-time">
              {intl.formatMessage({
                id: 'admin.status.maintenance.startTime',
                defaultMessage: 'Start time',
              })}
            </Label>
            <Input
              id="mw-time"
              type="time"
              value={values.startTime}
              onChange={(e) => set('startTime', e.target.value)}
            />
          </div>
          {values.repeat === 'weekly' && (
            <fieldset className="space-y-1.5 sm:col-span-3">
              <legend className="text-xs text-muted-foreground">
                {intl.formatMessage({
                  id: 'admin.status.maintenance.repeatDays',
                  defaultMessage: 'On',
                })}
              </legend>
              <div className="flex flex-wrap gap-1.5">
                {[1, 2, 3, 4, 5, 6, 0].map((day) => {
                  const on = values.repeatDays.includes(day)
                  return (
                    <button
                      key={day}
                      type="button"
                      aria-pressed={on}
                      onClick={() =>
                        set(
                          'repeatDays',
                          on
                            ? values.repeatDays.filter((d) => d !== day)
                            : [...values.repeatDays, day]
                        )
                      }
                      className={cn(
                        'rounded-md border px-2.5 py-1 text-xs',
                        on
                          ? 'border-foreground bg-foreground text-background'
                          : 'border-border/60 text-muted-foreground hover:text-foreground'
                      )}
                    >
                      {weekdayName(intl, day, 'short')}
                    </button>
                  )
                })}
              </div>
            </fieldset>
          )}
          <div className="space-y-1.5 sm:col-span-2">
            <Label>
              {intl.formatMessage({
                id: 'admin.status.maintenance.timezone',
                defaultMessage: 'Timezone',
              })}
            </Label>
            <Combobox
              value={values.timezone}
              onValueChange={(tz) => set('timezone', tz)}
              options={zoneOptions}
              ariaLabel={intl.formatMessage({
                id: 'admin.status.maintenance.timezone',
                defaultMessage: 'Timezone',
              })}
              className="w-full"
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="mw-duration">
              {intl.formatMessage({
                id: 'admin.status.maintenance.duration',
                defaultMessage: 'Duration (minutes)',
              })}
            </Label>
            <Input
              id="mw-duration"
              type="number"
              inputMode="numeric"
              min={1}
              value={values.duration}
              onChange={(e) => set('duration', e.target.value)}
            />
          </div>
        </div>
        {next ? (
          <p className="flex items-center gap-2 rounded-md bg-muted/60 px-3 py-2 text-xs">
            <CalendarIcon className="h-3.5 w-3.5 text-muted-foreground" aria-hidden />
            <span>
              <span className="font-semibold">
                {intl.formatMessage(
                  { id: 'admin.status.maintenance.next', defaultMessage: 'Next: {range}' },
                  { range: occurrenceRange(intl, next, values.timezone) }
                )}
              </span>
              {values.repeat !== 'none' && (
                <span className="text-muted-foreground">, {thenSummary(intl, schedule)}</span>
              )}
            </span>
          </p>
        ) : (
          shown('schedule') && <p className="text-xs text-destructive">{shown('schedule')}</p>
        )}
      </section>

      <AffectedMonitors
        monitors={monitors}
        chosen={chosen}
        onAdd={(id) => set('componentIds', [...values.componentIds, id])}
        onRemove={(id) =>
          set(
            'componentIds',
            values.componentIds.filter((c) => c !== id)
          )
        }
        error={shown('monitors')}
      />

      <div className="flex justify-end gap-2">
        <Button
          type="button"
          variant="ghost"
          onClick={() => void navigate({ to: '/admin/status', search: { view: 'maintenance' } })}
        >
          {intl.formatMessage({ id: 'admin.status.maintenance.cancel', defaultMessage: 'Cancel' })}
        </Button>
        <Button type="submit" disabled={saving}>
          {original
            ? intl.formatMessage({
                id: 'admin.status.maintenance.save',
                defaultMessage: 'Save changes',
              })
            : intl.formatMessage({
                id: 'admin.status.maintenance.scheduleButton',
                defaultMessage: 'Schedule maintenance',
              })}
        </Button>
      </div>

      {original && (
        <ConfirmDialog
          open={confirmDelete}
          onOpenChange={setConfirmDelete}
          variant="destructive"
          title={intl.formatMessage({
            id: 'admin.status.maintenance.deleteTitle',
            defaultMessage: 'Delete this maintenance window?',
          })}
          description={intl.formatMessage({
            id: 'admin.status.maintenance.deleteDescription',
            defaultMessage:
              'Its checks are no longer held, and an upcoming or running window comes off the status page.',
          })}
          confirmLabel={intl.formatMessage({
            id: 'admin.status.maintenance.delete',
            defaultMessage: 'Delete',
          })}
          isPending={remove.isPending}
          onConfirm={async () => {
            try {
              await remove.mutateAsync(original.id)
              void navigate({ to: '/admin/status', search: { view: 'maintenance' } })
            } catch (error) {
              toastError(error, saveFailed)
            } finally {
              setConfirmDelete(false)
            }
          }}
        />
      )}
    </form>
  )
}

interface MonitorChoice {
  id: string
  name: string
  publicName: string | null
  url: string | null
}

function AffectedMonitors({
  monitors,
  chosen,
  onAdd,
  onRemove,
  error,
}: {
  monitors: MonitorChoice[]
  chosen: MonitorChoice[]
  onAdd: (id: string) => void
  onRemove: (id: string) => void
  error: string | null
}) {
  const intl = useIntl()
  const [query, setQuery] = useState('')
  const q = query.trim().toLowerCase()
  const taken = new Set(chosen.map((m) => m.id))
  const matches = q
    ? monitors
        .filter((m) => !taken.has(m.id))
        .filter((m) =>
          [m.name, m.publicName ?? '', m.url ?? ''].some((s) => s.toLowerCase().includes(q))
        )
        .slice(0, 8)
    : []

  return (
    <section className="space-y-4 rounded-lg border border-border/60 bg-card p-4">
      <h2 className="flex items-center justify-between gap-3 text-sm font-semibold">
        {intl.formatMessage({
          id: 'admin.status.maintenance.monitors',
          defaultMessage: 'Affected monitors',
        })}
        <span className="text-xs font-normal tabular-nums text-muted-foreground">
          {intl.formatNumber(chosen.length)}
        </span>
      </h2>
      <div className="relative">
        <MagnifyingGlassIcon
          className="pointer-events-none absolute start-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
          aria-hidden
        />
        <Input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          className="ps-8"
          aria-label={intl.formatMessage({
            id: 'admin.status.maintenance.addMonitors',
            defaultMessage: 'Add monitors by name or URL',
          })}
          placeholder={intl.formatMessage({
            id: 'admin.status.maintenance.addMonitors',
            defaultMessage: 'Add monitors by name or URL',
          })}
        />
        {matches.length > 0 && (
          <ul
            role="listbox"
            className="absolute start-0 end-0 top-full z-50 mt-1 rounded-md border border-border/60 bg-popover py-1 shadow-md"
          >
            {matches.map((m) => (
              <li key={m.id}>
                <button
                  type="button"
                  role="option"
                  aria-selected={false}
                  onClick={() => {
                    onAdd(m.id)
                    setQuery('')
                  }}
                  className="flex w-full flex-col items-start px-3 py-1.5 text-start hover:bg-muted"
                >
                  <Written className="text-sm">{m.name}</Written>
                  {m.url && <span className="text-xs text-muted-foreground">{m.url}</span>}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
      {chosen.length > 0 && (
        <ul className="divide-y divide-border/50 rounded-md border border-border/50">
          {chosen.map((m) => (
            <li
              key={m.id}
              data-affected-monitor={m.id}
              className="flex items-center gap-3 py-2 ps-3 pe-1"
            >
              <div className="min-w-0 flex-1">
                <Written as="p" className="truncate text-sm font-medium">
                  {m.name}
                </Written>
                <p className="truncate text-xs text-muted-foreground">
                  {intl.formatMessage(
                    { id: 'admin.status.maintenance.shownAs', defaultMessage: 'Shown as {name}' },
                    { name: writtenName(m.publicName?.trim() || m.name) }
                  )}
                </p>
              </div>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                aria-label={intl.formatMessage(
                  { id: 'admin.status.maintenance.removeNamed', defaultMessage: 'Remove {name}' },
                  { name: m.name }
                )}
                onClick={() => onRemove(m.id)}
              >
                {intl.formatMessage({
                  id: 'admin.status.maintenance.remove',
                  defaultMessage: 'Remove',
                })}
              </Button>
            </li>
          ))}
        </ul>
      )}
      {error && <p className="text-xs text-destructive">{error}</p>}
    </section>
  )
}
