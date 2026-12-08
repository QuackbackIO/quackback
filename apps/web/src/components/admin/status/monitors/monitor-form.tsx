/**
 * New monitor and Edit monitor, one card per question, like the Maintenance
 * editor:
 *
 * - **Check**: the type (HTTP(S), Keyword, Port, DNS, Heartbeat, Inbound
 *   alert, Manual) as a segmented grid with the chosen type's hint below. On
 *   a plan without checked monitors the checked types carry the plan that has
 *   them (or a lock) and cannot be chosen. Then the URL with Test now beside
 *   it and the result inline; Port swaps the URL for a host and port, DNS for
 *   a name and record type (`monitor-check-fields.tsx`), Heartbeat for its
 *   ping URL (issued on save, shown once) and a grace period, Inbound alert
 *   for its webhook URL and the payload shape (`monitor-inbound-fields.tsx`).
 *   Then the name and the interval, with where checks run from beneath it.
 *   **Advanced** (HTTP(S) and Keyword) is the card's folded footer row.
 * - **Alerts**: who gets Down alerts and Up alerts (everyone who manages the
 *   status page, chosen teammates, or off), and the certificate expiry
 *   warning for a check that reads a certificate.
 * - **On the status page**: Visibility in the card's title row. Hidden folds
 *   the card to one line.
 * - **When it goes Down**: the status shown, and Confirm first or Post
 *   automatically.
 *
 * Manual keeps only the Check card's names and the status page card.
 */
import { useEffect, useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link, useNavigate } from '@tanstack/react-router'
import { useIntl, type IntlShape } from 'react-intl'
import { ChevronDownIcon, ChevronRightIcon, XMarkIcon } from '@heroicons/react/20/solid'
// The 24px lock: the 20px one rides in the help center's icon chunk, and sharing it would split that chunk.
import { LockClosedIcon } from '@heroicons/react/24/solid'
import { Button } from '@/components/ui/button'
import { Written } from '@/components/shared/written'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Checkbox } from '@/components/ui/checkbox'
import { Switch } from '@/components/ui/switch'
import { Skeleton } from '@/components/ui/skeleton'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { PageHeader } from '@/components/shared/page-header'
import { SegmentMultiSelect } from '@/components/admin/segments/segment-multi-select'
import { useSegments } from '@/lib/client/hooks/use-segments-queries'
import { cn } from '@/lib/shared/utils'
import { toastError } from '@/lib/client/error-notice'
import {
  statusComponentQueries,
  statusMonitorQueries,
  type StatusComponentAdmin,
  type StatusMonitorHealthList,
} from '@/lib/client/queries/status'
import {
  useCreateStatusComponent,
  useTestStatusMonitorNow,
  useUpdateStatusComponent,
} from '@/lib/client/mutations/status'
import { COMPONENT_STATUS_COLORS, componentStatusLabel } from '../status-admin-colors'
import { StatusNoAccess, useStatusAccess } from '../status-access'
import { PlanLine } from './monitors-list-view'
import { durationLabel, failedLine, typeLabel } from './monitor-labels'
import {
  emptyMonitorForm,
  formFromComponent,
  intervalChoices,
  isHttpCheck,
  isProbed,
  parseExpectedStatus,
  readsCertificate,
  testInputFromForm,
  toSavePayload,
  validateMonitorForm,
  type MonitorFormError,
  type MonitorFormValues,
  type MonitorType,
} from './monitor-model'
import { MonitorNotFound } from './monitor-page'
import { PingUrlDialog } from './monitor-ping-url'
import { TestNowResult } from './monitor-test-now'
import { AlertRecipientsField, useAlertTeammates } from './monitor-alert-recipients'
import { DnsCheckFields, PortCheckFields } from './monitor-check-fields'
import { InboundAlertFields, inboundErrorMessage } from './monitor-inbound-fields'
import { MonitorLocationsField } from './monitor-locations-field'
import { initialCheckSources, locationsOffered } from './monitor-locations'

const TYPES: MonitorType[] = ['http', 'keyword', 'port', 'dns', 'heartbeat', 'inbound', 'manual']
const DOWN_STATUSES = ['major_outage', 'partial_outage', 'degraded_performance'] as const
const FALLBACK_FLOOR = 30

export function MonitorFormPage({
  monitorId,
  defaultGroupId = null,
}: {
  monitorId: string | null
  defaultGroupId?: string | null
}) {
  const access = useStatusAccess()
  const components = useQuery({ ...statusComponentQueries.list(), enabled: access.canManage })
  const health = useQuery({ ...statusMonitorQueries.health(), enabled: access.canManage })
  if (!access.canManage) return <StatusNoAccess view="monitors" />
  if (!components.data || (!health.data && health.isLoading)) {
    return (
      <div className="max-w-3xl w-full p-6 space-y-3">
        <Skeleton className="h-8 w-48" />
        <Skeleton className="h-20 w-full" />
        <Skeleton className="h-40 w-full" />
      </div>
    )
  }
  const all = [...components.data.ungrouped, ...components.data.groups.flatMap((g) => g.components)]
  const original = monitorId ? (all.find((c) => c.id === monitorId) ?? null) : null
  if (monitorId && !original) return <MonitorNotFound />
  return (
    <MonitorForm
      key={monitorId ?? 'new'}
      original={original}
      groups={components.data.groups.map((g) => ({ id: g.id, name: g.name }))}
      health={health.data}
      defaultGroupId={defaultGroupId}
    />
  )
}

export function MonitorForm({
  original,
  groups,
  health,
  defaultGroupId,
}: {
  original: StatusComponentAdmin | null
  groups: Array<{ id: string; name: string }>
  health: StatusMonitorHealthList | undefined
  defaultGroupId: string | null
}) {
  const intl = useIntl()
  const navigate = useNavigate()
  const segments = useSegments()
  const create = useCreateStatusComponent()
  const update = useUpdateStatusComponent()
  const testNow = useTestStatusMonitorNow()
  const teammates = useAlertTeammates()
  const floor = health?.limits.minIntervalSeconds ?? FALLBACK_FLOOR
  const locations = health?.locations ?? []
  const maxLocations = health?.limits.maxLocations ?? null
  const offersLocations = locationsOffered(locations, maxLocations)
  const [values, setValues] = useState<MonitorFormValues>(() => {
    const start = original
      ? formFromComponent(original, floor)
      : emptyMonitorForm(floor, defaultGroupId)
    return offersLocations
      ? {
          ...start,
          checkSources: initialCheckSources(start.checkSources, locations, maxLocations),
        }
      : start
  })
  const [submitted, setSubmitted] = useState(false)
  const [advancedOpen, setAdvancedOpen] = useState(false)
  const [pingUrl, setPingUrl] = useState<{
    url: string
    id: string
    kind: 'ping' | 'webhook'
  } | null>(null)
  const set = <K extends keyof MonitorFormValues>(key: K, value: MonitorFormValues[K]) =>
    setValues((v) => ({ ...v, [key]: value }))

  // A new form's default type is HTTP(S) only where the plan has checked monitors.
  const checkedLocked = health?.limits.maxMonitors === 0
  const noRoomLeft =
    health?.limits.maxMonitors != null &&
    health.limits.maxMonitors > 0 &&
    health.limits.usedMonitors >= health.limits.maxMonitors &&
    (!original || original.checkType === 'manual')
  useEffect(() => {
    if (!original && checkedLocked) setValues((v) => ({ ...v, type: 'manual' }))
  }, [original, checkedLocked])

  const errors = useMemo(() => validateMonitorForm(values, floor), [values, floor])
  const errorFor = (field: MonitorFormError['field']) =>
    submitted ? errors.find((e) => e.field === field) : undefined
  const probed = isProbed(values.type)
  const checked = values.type !== 'manual'
  // An Inbound alert monitor is checked by its alerts: it has no interval.
  const interval = checked && values.type !== 'inbound'
  const pending = create.isPending || update.isPending

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    setSubmitted(true)
    if (errors.length > 0) return
    const payload = toSavePayload(values, original, floor, { locations: offersLocations })
    try {
      if (original) {
        showOrLeave(await update.mutateAsync({ id: original.id, ...payload }))
      } else {
        showOrLeave(await create.mutateAsync(payload))
      }
    } catch (error) {
      toastError(error, failedLine(intl))
    }
  }

  /** Show the push URL a save issued, once; otherwise go on. */
  function showOrLeave(row: StatusComponentAdmin) {
    if (row.pingUrl) setPingUrl({ url: row.pingUrl, id: row.id, kind: 'ping' })
    else if (row.webhookUrl) setPingUrl({ url: row.webhookUrl, id: row.id, kind: 'webhook' })
    else leave(row.id, row.checkType !== 'manual')
  }

  function leave(id: string, toPage: boolean) {
    if (toPage)
      void navigate({ to: '/admin/status/monitors/$monitorId', params: { monitorId: id } })
    else void navigate({ to: '/admin/status/monitors' })
  }

  function runTest() {
    const hostCheck = testInputFromForm(values)
    if (hostCheck) {
      testNow.mutate(hostCheck, { onError: (error) => toastError(error, failedLine(intl)) })
      return
    }
    const expected = parseExpectedStatus(values.expectedStatus) ?? undefined
    testNow.mutate(
      {
        url: values.url.trim(),
        method: values.method,
        headers: [
          ...values.headers.filter((h) => h.name.trim()),
          ...values.secretHeaders
            .filter((h) => h.name.trim() && h.value)
            .map((h) => ({ name: h.name, value: h.value, secret: true })),
        ],
        expectedStatus: expected && expected.length > 0 ? expected : undefined,
        keyword:
          values.type === 'keyword' && values.keywordText.trim()
            ? { text: values.keywordText.trim(), mode: values.keywordMode }
            : undefined,
        timeoutMs: values.timeoutSeconds * 1000,
        monitorId: original?.id,
      },
      { onError: (error) => toastError(error, failedLine(intl)) }
    )
  }

  const checkFieldProps = {
    values,
    set,
    errorFor,
    fieldError: (field: MonitorFormError['field']) => <FieldError error={errorFor(field)} />,
    canTest: testInputFromForm(values) !== null && !testNow.isPending,
    onTest: runTest,
    testResult: testNow.data,
  }

  const title = original
    ? intl.formatMessage({
        id: 'admin.status.monitors.form.editTitle',
        defaultMessage: 'Edit monitor',
      })
    : intl.formatMessage({ id: 'admin.status.monitors.new', defaultMessage: 'New monitor' })

  const showHint = probed && !offersLocations
  const lockLabel = health?.upgrade?.planName

  return (
    <form
      onSubmit={submit}
      noValidate
      className="max-w-3xl w-full flex flex-col gap-5 px-6 pt-4 pb-10"
    >
      <PageHeader
        title={title}
        crumbs={[
          {
            label: intl.formatMessage({
              id: 'admin.status.monitors.title',
              defaultMessage: 'Monitors',
            }),
            to: '/admin/status/monitors',
          },
          ...(original
            ? [
                {
                  label: original.name,
                  written: true,
                  to:
                    original.checkType === 'manual'
                      ? undefined
                      : '/admin/status/monitors/$monitorId',
                  params: { monitorId: original.id },
                },
              ]
            : []),
        ]}
      />

      <FormCard
        data-check-card=""
        title={intl.formatMessage({
          id: 'admin.status.monitors.page.check',
          defaultMessage: 'Check',
        })}
        footer={
          isHttpCheck(values.type) && (
            <AdvancedSection
              values={values}
              set={set}
              setValues={setValues}
              open={advancedOpen}
              onToggle={() => setAdvancedOpen((o) => !o)}
              errorFor={errorFor}
            />
          )
        }
      >
        <div className="space-y-2">
          <RadioGroup
            value={values.type}
            onValueChange={(v) => set('type', v as MonitorType)}
            aria-label={intl.formatMessage({
              id: 'admin.status.monitors.form.type',
              defaultMessage: 'Monitor type',
            })}
            className="grid grid-cols-2 gap-0.5 rounded-lg bg-muted p-0.5 sm:grid-cols-4"
          >
            {TYPES.map((type) => {
              const locked = type !== 'manual' && (checkedLocked || noRoomLeft)
              return (
                <label
                  key={type}
                  data-type-tile={type}
                  className={cn(
                    'flex h-8 min-w-0 cursor-pointer items-center justify-center gap-1.5 rounded-md px-2 text-sm text-muted-foreground',
                    'has-[[data-checked]]:bg-background has-[[data-checked]]:font-medium has-[[data-checked]]:text-foreground has-[[data-checked]]:shadow-xs',
                    // Seven types: Manual takes a whole row on two columns, so it is not left alone in half of one.
                    type === 'manual' && 'col-span-2 sm:col-span-1',
                    locked && 'cursor-not-allowed opacity-60'
                  )}
                >
                  <RadioGroupItem value={type} disabled={locked} className="sr-only" />
                  <span className="truncate" title={typeLabel(intl, type)}>
                    {typeLabel(intl, type)}
                  </span>
                  {/* The plan badge needs room: narrower tiles show a lock, and PlanLine names the plan. */}
                  {locked && (
                    <LockClosedIcon
                      aria-hidden="true"
                      className={cn('size-3.5 shrink-0', checkedLocked && lockLabel && 'lg:hidden')}
                    />
                  )}
                  {locked && checkedLocked && lockLabel && (
                    <span className="hidden shrink-0 rounded-full bg-muted px-1.5 text-[11px] font-medium text-muted-foreground lg:inline">
                      {lockLabel}
                    </span>
                  )}
                </label>
              )
            })}
          </RadioGroup>
          <p className="text-xs text-muted-foreground">{typeHint(intl, values.type)}</p>
          <PlanLine health={health} />
        </div>

        {values.type === 'port' && <PortCheckFields {...checkFieldProps} />}
        {values.type === 'dns' && <DnsCheckFields {...checkFieldProps} />}

        {isHttpCheck(values.type) && (
          <div className="space-y-1.5">
            <Label htmlFor="monitor-url">
              {intl.formatMessage({ id: 'admin.status.monitors.form.url', defaultMessage: 'URL' })}
            </Label>
            <div className="flex gap-2">
              <Input
                id="monitor-url"
                type="url"
                inputMode="url"
                placeholder="https://example.com/health"
                value={values.url}
                onChange={(e) => set('url', e.target.value)}
                aria-invalid={!!errorFor('url')}
              />
              <Button
                type="button"
                variant="outline"
                onClick={runTest}
                disabled={!/^https?:\/\/\S+/i.test(values.url.trim()) || testNow.isPending}
              >
                {intl.formatMessage({
                  id: 'admin.status.monitors.testNow',
                  defaultMessage: 'Test now',
                })}
              </Button>
            </div>
            <FieldError error={errorFor('url')} />
            <TestNowResult response={testNow.data} />
          </div>
        )}

        {values.type === 'keyword' && (
          <div className="grid gap-3 sm:grid-cols-[1fr_12rem]">
            <div className="space-y-1.5">
              <Label htmlFor="monitor-keyword">
                {intl.formatMessage({
                  id: 'admin.status.monitors.form.keyword',
                  defaultMessage: 'Keyword',
                })}
              </Label>
              <Input
                id="monitor-keyword"
                dir="auto"
                value={values.keywordText}
                onChange={(e) => set('keywordText', e.target.value)}
                aria-invalid={!!errorFor('keywordText')}
              />
              <FieldError error={errorFor('keywordText')} />
            </div>
            <div className="space-y-1.5">
              <Label>
                {intl.formatMessage({
                  id: 'admin.status.monitors.form.keywordMode',
                  defaultMessage: 'Up when the page',
                })}
              </Label>
              <Select
                value={values.keywordMode}
                onValueChange={(v) => set('keywordMode', v as 'present' | 'absent')}
              >
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="present">
                    {intl.formatMessage({
                      id: 'admin.status.monitors.form.keywordPresent',
                      defaultMessage: 'contains it',
                    })}
                  </SelectItem>
                  <SelectItem value="absent">
                    {intl.formatMessage({
                      id: 'admin.status.monitors.form.keywordAbsent',
                      defaultMessage: 'does not contain it',
                    })}
                  </SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
        )}

        {values.type === 'heartbeat' && (
          <div className="space-y-1.5">
            <Label>
              {intl.formatMessage({
                id: 'admin.status.monitors.ping.title',
                defaultMessage: 'Ping URL',
              })}
            </Label>
            <p className="text-xs text-muted-foreground">
              {original?.checkType === 'heartbeat'
                ? intl.formatMessage({
                    id: 'admin.status.monitors.form.pingKept',
                    defaultMessage:
                      'The ping URL stays the same. Issue a new one from the monitor page.',
                  })
                : intl.formatMessage({
                    id: 'admin.status.monitors.form.pingOnSave',
                    defaultMessage: 'Your ping URL is shown when you save.',
                  })}
            </p>
          </div>
        )}

        {values.type === 'inbound' && (
          <InboundAlertFields
            inbound={values.inbound}
            onChange={(next) => set('inbound', next)}
            issued={original?.checkType === 'inbound'}
            errorFor={errorFor}
            fieldError={checkFieldProps.fieldError}
          />
        )}

        <div className={cn('grid gap-3', interval && 'sm:grid-cols-[1fr_14rem]')}>
          <div className="space-y-1.5">
            <Label htmlFor="monitor-name">
              {intl.formatMessage({
                id: 'admin.status.monitors.form.name',
                defaultMessage: 'Friendly name',
              })}
            </Label>
            <Input
              id="monitor-name"
              dir="auto"
              value={values.name}
              onChange={(e) => set('name', e.target.value)}
              aria-invalid={!!errorFor('name')}
            />
            <FieldError error={errorFor('name')} />
          </div>
          {interval && (
            <div className="space-y-1.5">
              <Label>
                {values.type === 'heartbeat'
                  ? intl.formatMessage({
                      id: 'admin.status.monitors.form.period',
                      defaultMessage: 'Expect a ping every',
                    })
                  : intl.formatMessage({
                      id: 'admin.status.monitors.form.interval',
                      defaultMessage: 'Monitoring interval',
                    })}
              </Label>
              <Select
                value={String(values.intervalSeconds)}
                onValueChange={(v) => set('intervalSeconds', Number(v))}
              >
                <SelectTrigger
                  className="w-full"
                  aria-label={intl.formatMessage({
                    id: 'admin.status.monitors.form.interval',
                    defaultMessage: 'Monitoring interval',
                  })}
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {intervalChoices(floor, original?.intervalSeconds).map((s) => (
                    <SelectItem key={s} value={String(s)}>
                      {intl.formatMessage(
                        {
                          id: 'admin.status.monitors.form.every',
                          defaultMessage: 'Every {duration}',
                        },
                        { duration: durationLabel(intl, s * 1000) }
                      )}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {showHint && (
                <p className="text-xs text-muted-foreground" data-checked-from="">
                  {health?.locationLabel
                    ? intl.formatMessage(
                        {
                          id: 'admin.status.monitors.form.checkedFrom',
                          defaultMessage: 'From {location}',
                        },
                        { location: health.locationLabel }
                      )
                    : intl.formatMessage({
                        id: 'admin.status.monitors.form.checkedFromServer',
                        defaultMessage: 'From this server',
                      })}
                </p>
              )}
            </div>
          )}
        </div>

        {values.type === 'heartbeat' && (
          <div className="max-w-xs space-y-1.5">
            <Label htmlFor="monitor-grace">
              {intl.formatMessage({
                id: 'admin.status.monitors.form.grace',
                defaultMessage: 'Grace period',
              })}
            </Label>
            <div className="flex items-center gap-2 text-sm">
              <Input
                id="monitor-grace"
                type="number"
                min={1}
                max={1440}
                className="w-24"
                placeholder={String(Math.max(1, Math.ceil(values.intervalSeconds / 600)))}
                value={values.graceMinutes ?? ''}
                onChange={(e) =>
                  set('graceMinutes', e.target.value ? Math.max(1, Number(e.target.value)) : null)
                }
              />
              <span className="text-muted-foreground">
                {intl.formatMessage({
                  id: 'admin.status.monitors.form.minutes',
                  defaultMessage: 'minutes',
                })}
              </span>
            </div>
          </div>
        )}

        {probed && offersLocations && (
          <MonitorLocationsField
            locations={locations}
            maxLocations={maxLocations}
            checkSources={values.checkSources}
            downQuorum={values.downQuorum}
            onChange={(next) => setValues((v) => ({ ...v, ...next }))}
          />
        )}
      </FormCard>

      {checked && (
        <FormCard
          title={intl.formatMessage({
            id: 'admin.status.monitors.form.alerts',
            defaultMessage: 'Alerts',
          })}
          aside={
            <span className="text-xs text-muted-foreground">
              {intl.formatMessage({
                id: 'admin.status.monitors.form.alertsAside',
                defaultMessage: 'Team only, never public',
              })}
            </span>
          }
        >
          <AlertRecipientsField
            id="down-alerts"
            label={intl.formatMessage({
              id: 'admin.status.monitors.form.downAlerts',
              defaultMessage: 'Down alerts',
            })}
            value={values.downAlerts}
            onChange={(next) => set('downAlerts', next)}
            teammates={teammates}
            invalid={!!errorFor('downAlerts')}
            error={errorFor('downAlerts') && <FieldError error={errorFor('downAlerts')} />}
          />
          <AlertRecipientsField
            id="up-alerts"
            label={intl.formatMessage({
              id: 'admin.status.monitors.form.upAlerts',
              defaultMessage: 'Up alerts',
            })}
            value={values.upAlerts}
            onChange={(next) => set('upAlerts', next)}
            teammates={teammates}
            invalid={!!errorFor('upAlerts')}
            error={errorFor('upAlerts') && <FieldError error={errorFor('upAlerts')} />}
          />
          {readsCertificate(values) && (
            <div className="grid sm:grid-cols-[9rem_minmax(0,1fr)] sm:gap-x-3">
              <label className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-sm sm:col-start-2">
                <Checkbox
                  checked={values.certWarn}
                  onCheckedChange={(c) => set('certWarn', c === true)}
                  data-in-label
                />
                {intl.formatMessage({
                  id: 'admin.status.monitors.form.certWarn',
                  defaultMessage: 'Certificate expiry warning',
                })}
                <span className="text-xs text-muted-foreground">
                  {intl.formatMessage({
                    id: 'admin.status.monitors.form.certWarnDays',
                    defaultMessage: '14 and 3 days before',
                  })}
                </span>
              </label>
            </div>
          )}
        </FormCard>
      )}

      <StatusPageCard
        values={values}
        set={set}
        groups={groups}
        segments={segments.data ?? []}
        errorFor={errorFor}
      />

      {checked && values.visibility !== 'hidden' && (
        <WhenDown values={values} set={set} errorFor={errorFor} />
      )}

      <div className="flex items-center justify-end gap-2 pt-1">
        <Button type="button" variant="ghost" asChild>
          <Link
            to={
              original && original.checkType !== 'manual'
                ? '/admin/status/monitors/$monitorId'
                : '/admin/status/monitors'
            }
            params={{ monitorId: original?.id ?? '' }}
          >
            {intl.formatMessage({ id: 'admin.status.monitors.cancel', defaultMessage: 'Cancel' })}
          </Link>
        </Button>
        <Button type="submit" disabled={pending}>
          {original
            ? intl.formatMessage({
                id: 'admin.status.monitors.save',
                defaultMessage: 'Save changes',
              })
            : intl.formatMessage({
                id: 'admin.status.monitors.form.create',
                defaultMessage: 'Create monitor',
              })}
        </Button>
      </div>

      <PingUrlDialog
        url={pingUrl?.url ?? null}
        kind={pingUrl?.kind ?? 'ping'}
        onClose={() => {
          const id = pingUrl?.id
          setPingUrl(null)
          if (id) leave(id, true)
        }}
      />
    </form>
  )
}

function typeHint(intl: IntlShape, type: MonitorType): string {
  switch (type) {
    case 'http':
      return intl.formatMessage({
        id: 'admin.status.monitors.hint.http',
        defaultMessage: 'Checks the status code',
      })
    case 'keyword':
      return intl.formatMessage({
        id: 'admin.status.monitors.hint.keyword',
        defaultMessage: 'Looks for text on the page',
      })
    case 'port':
      return intl.formatMessage({
        id: 'admin.status.monitors.hint.port',
        defaultMessage: 'Checks a port accepts connections',
      })
    case 'dns':
      return intl.formatMessage({
        id: 'admin.status.monitors.hint.dns',
        defaultMessage: 'Checks a name resolves',
      })
    case 'heartbeat':
      return intl.formatMessage({
        id: 'admin.status.monitors.hint.heartbeat',
        defaultMessage: 'Your job pings us',
      })
    case 'inbound':
      return intl.formatMessage({
        id: 'admin.status.monitors.hint.inbound',
        defaultMessage: 'Another tool sends alerts',
      })
    case 'manual':
      return intl.formatMessage({
        id: 'admin.status.monitors.hint.manual',
        defaultMessage: 'You set the status',
      })
  }
}

export function errorMessage(intl: IntlShape, error: MonitorFormError): string {
  switch (error.field) {
    case 'inboundStatePath':
    case 'inboundValues':
    case 'inboundSignatureHeader':
    case 'inboundSecret':
      return inboundErrorMessage(intl, error)
    case 'name':
      return intl.formatMessage({
        id: 'admin.status.monitors.error.name',
        defaultMessage: 'Enter a friendly name.',
      })
    case 'url':
      return error.code === 'required'
        ? intl.formatMessage({
            id: 'admin.status.monitors.error.urlRequired',
            defaultMessage: 'Enter the URL to check.',
          })
        : intl.formatMessage({
            id: 'admin.status.monitors.error.urlInvalid',
            defaultMessage: 'Enter a full http:// or https:// URL.',
          })
    case 'keywordText':
      return intl.formatMessage({
        id: 'admin.status.monitors.error.keyword',
        defaultMessage: 'Enter the text to look for.',
      })
    case 'host':
      return error.code === 'required'
        ? intl.formatMessage({
            id: 'admin.status.monitors.error.hostRequired',
            defaultMessage: 'Enter the host to check.',
          })
        : intl.formatMessage({
            id: 'admin.status.monitors.error.hostInvalid',
            defaultMessage: 'Enter a host name or IP address, without http://.',
          })
    case 'port':
      return intl.formatMessage({
        id: 'admin.status.monitors.error.port',
        defaultMessage: 'Enter a port from 1 to 65535.',
      })
    case 'resolver':
      return intl.formatMessage({
        id: 'admin.status.monitors.error.resolver',
        defaultMessage: 'Enter the DNS server as an IP address, or leave it blank.',
      })
    case 'answerValue':
      return intl.formatMessage({
        id: 'admin.status.monitors.error.answer',
        defaultMessage: 'Enter the answer to look for.',
      })
    case 'expectedStatus':
      return intl.formatMessage({
        id: 'admin.status.monitors.error.expected',
        defaultMessage: 'Use codes like 200 or 2xx, separated by commas.',
      })
    case 'escalationMinutes':
      return intl.formatMessage(
        {
          id: 'admin.status.monitors.error.escalation',
          defaultMessage: 'Wait at least {minutes} minutes: two monitoring intervals.',
        },
        { minutes: error.minimum }
      )
    case 'segmentIds':
      return intl.formatMessage({
        id: 'admin.status.monitors.error.segments',
        defaultMessage: 'Choose at least one segment.',
      })
    case 'secretHeaders':
      return intl.formatMessage(
        { id: 'admin.status.monitors.error.secret', defaultMessage: 'Enter a value for {name}.' },
        { name: error.name }
      )
    case 'downAlerts':
    case 'upAlerts':
      return intl.formatMessage({
        id: 'admin.status.monitors.error.alertRecipients',
        defaultMessage: 'Choose at least one teammate, or turn these alerts off.',
      })
  }
}

function FieldError({ error }: { error: MonitorFormError | undefined }) {
  const intl = useIntl()
  if (!error) return null
  return (
    <p role="alert" className="text-xs text-destructive">
      {errorMessage(intl, error)}
    </p>
  )
}

type Setter = <K extends keyof MonitorFormValues>(key: K, value: MonitorFormValues[K]) => void

function advancedSummary(intl: IntlShape, values: MonitorFormValues): string {
  const headers = values.headers.length + values.secretHeaders.length
  return [
    values.method,
    intl.formatMessage(
      { id: 'admin.status.monitors.page.expects', defaultMessage: 'expects {codes}' },
      { codes: values.expectedStatus || '2xx' }
    ),
    intl.formatMessage(
      { id: 'admin.status.monitors.form.timeoutSummary', defaultMessage: 'timeout {duration}' },
      { duration: durationLabel(intl, values.timeoutSeconds * 1000) }
    ),
    headers === 0
      ? intl.formatMessage({
          id: 'admin.status.monitors.form.noHeaders',
          defaultMessage: 'no headers',
        })
      : intl.formatMessage(
          {
            id: 'admin.status.monitors.form.headerCount',
            defaultMessage: '{count, plural, one {# header} other {# headers}}',
          },
          { count: headers }
        ),
    values.type === 'keyword' && values.keywordText
      ? intl.formatMessage(
          { id: 'admin.status.monitors.form.keywordSummary', defaultMessage: 'keyword “{text}”' },
          { text: values.keywordText }
        )
      : intl.formatMessage({
          id: 'admin.status.monitors.form.noKeyword',
          defaultMessage: 'no keyword',
        }),
  ].join(' · ')
}

function AdvancedSection({
  values,
  set,
  setValues,
  open,
  onToggle,
  errorFor,
}: {
  values: MonitorFormValues
  set: Setter
  setValues: React.Dispatch<React.SetStateAction<MonitorFormValues>>
  open: boolean
  onToggle: () => void
  errorFor: (field: MonitorFormError['field']) => MonitorFormError | undefined
}) {
  const intl = useIntl()
  // A folded section with a problem in it opens, so the message is seen.
  const hasError = !!(errorFor('expectedStatus') || errorFor('secretHeaders'))
  const shown = open || hasError
  const methods =
    values.type === 'keyword' ? (['GET', 'POST'] as const) : (['GET', 'HEAD', 'POST'] as const)
  return (
    <div className="border-t border-border/50">
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={shown}
        className="flex w-full items-start gap-2 px-4 py-2.5 text-start"
      >
        {shown ? (
          <ChevronDownIcon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
        ) : (
          <ChevronRightIcon className="rtl:-scale-x-100 mt-0.5 size-4 shrink-0 text-muted-foreground" />
        )}
        <span className="min-w-0">
          <span className="block text-sm font-medium">
            {intl.formatMessage({
              id: 'admin.status.monitors.form.advanced',
              defaultMessage: 'Advanced',
            })}
          </span>
          <span className="block truncate text-xs text-muted-foreground">
            {advancedSummary(intl, values)}
          </span>
        </span>
      </button>
      {shown && (
        <div className="space-y-4 border-t border-border/50 p-4">
          <div className="grid gap-3 sm:grid-cols-3">
            <div className="space-y-1.5">
              <Label>
                {intl.formatMessage({
                  id: 'admin.status.monitors.form.method',
                  defaultMessage: 'Method',
                })}
              </Label>
              <Select
                value={values.method}
                onValueChange={(v) => set('method', v as MonitorFormValues['method'])}
              >
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {methods.map((m) => (
                    <SelectItem key={m} value={m}>
                      {m}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="monitor-expected">
                {intl.formatMessage({
                  id: 'admin.status.monitors.form.expected',
                  defaultMessage: 'Expected codes',
                })}
              </Label>
              <Input
                id="monitor-expected"
                value={values.expectedStatus}
                onChange={(e) => set('expectedStatus', e.target.value)}
                aria-invalid={!!errorFor('expectedStatus')}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="monitor-timeout">
                {intl.formatMessage({
                  id: 'admin.status.monitors.form.timeoutSeconds',
                  defaultMessage: 'Timeout (seconds)',
                })}
              </Label>
              <Input
                id="monitor-timeout"
                type="number"
                min={1}
                max={30}
                value={values.timeoutSeconds}
                onChange={(e) =>
                  set('timeoutSeconds', Math.min(30, Math.max(1, Number(e.target.value) || 1)))
                }
              />
            </div>
          </div>
          <FieldError error={errorFor('expectedStatus')} />

          <HeaderList
            label={intl.formatMessage({
              id: 'admin.status.monitors.form.headers',
              defaultMessage: 'Headers',
            })}
            rows={values.headers.map((h) => ({ ...h, stored: false }))}
            onChange={(rows) =>
              set(
                'headers',
                rows.map(({ name, value }) => ({ name, value }))
              )
            }
          />
          <HeaderList
            label={intl.formatMessage({
              id: 'admin.status.monitors.form.secretHeaders',
              defaultMessage: 'Secret headers',
            })}
            hint={intl.formatMessage({
              id: 'admin.status.monitors.form.secretHint',
              defaultMessage: 'Sent with each check and never shown again.',
            })}
            secret
            rows={values.secretHeaders}
            onChange={(rows) =>
              setValues((v) => ({ ...v, secretHeaders: rows, secretHeadersTouched: true }))
            }
          />
          <FieldError error={errorFor('secretHeaders')} />
        </div>
      )}
    </div>
  )
}

function HeaderList({
  label,
  hint,
  secret,
  rows,
  onChange,
}: {
  label: string
  hint?: string
  secret?: boolean
  rows: Array<{ name: string; value: string; stored: boolean }>
  onChange: (rows: Array<{ name: string; value: string; stored: boolean }>) => void
}) {
  const intl = useIntl()
  const nameLabel = intl.formatMessage({
    id: 'admin.status.monitors.form.headerName',
    defaultMessage: 'Name',
  })
  const valueLabel = intl.formatMessage({
    id: 'admin.status.monitors.form.headerValue',
    defaultMessage: 'Value',
  })
  return (
    <div className="space-y-2">
      <div>
        <p className="text-sm font-medium">{label}</p>
        {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
      </div>
      {rows.map((row, i) => (
        <div key={i} className="flex gap-2">
          <Input
            aria-label={nameLabel}
            placeholder={nameLabel}
            value={row.name}
            disabled={row.stored}
            onChange={(e) =>
              onChange(rows.map((r, j) => (j === i ? { ...r, name: e.target.value } : r)))
            }
          />
          <Input
            aria-label={valueLabel}
            type={secret ? 'password' : 'text'}
            autoComplete="off"
            placeholder={
              row.stored
                ? intl.formatMessage({
                    id: 'admin.status.monitors.form.secretKept',
                    defaultMessage: 'Saved, type to replace',
                  })
                : valueLabel
            }
            value={row.value}
            onChange={(e) =>
              onChange(rows.map((r, j) => (j === i ? { ...r, value: e.target.value } : r)))
            }
          />
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label={intl.formatMessage({
              id: 'admin.status.monitors.form.removeHeader',
              defaultMessage: 'Remove',
            })}
            onClick={() => onChange(rows.filter((_, j) => j !== i))}
          >
            <XMarkIcon className="size-4" />
          </Button>
        </div>
      ))}
      <Button
        type="button"
        variant="ghost"
        size="sm"
        onClick={() => onChange([...rows, { name: '', value: '', stored: false }])}
      >
        {intl.formatMessage({
          id: 'admin.status.monitors.form.addHeader',
          defaultMessage: '+ Add header',
        })}
      </Button>
    </div>
  )
}

/** One card per question: a title row (with an aside or a control), the body, and an optional footer row. */
function FormCard({
  title,
  aside,
  footer,
  children,
  className,
  ...rest
}: {
  title: string
  aside?: React.ReactNode
  footer?: React.ReactNode
  children?: React.ReactNode
} & Omit<React.ComponentProps<'section'>, 'title'>) {
  return (
    <section className={cn('rounded-lg border border-border/60 bg-card', className)} {...rest}>
      <header className="flex min-h-12 flex-wrap items-center justify-between gap-x-3 gap-y-2 border-b border-border/50 px-4 py-2">
        <h2 className="text-sm font-semibold">{title}</h2>
        {aside}
      </header>
      <div className="space-y-4 p-4">{children}</div>
      {footer}
    </section>
  )
}

function StatusPageCard({
  values,
  set,
  groups,
  segments,
  errorFor,
}: {
  values: MonitorFormValues
  set: Setter
  groups: Array<{ id: string; name: string }>
  segments: Parameters<typeof SegmentMultiSelect>[0]['segments']
  errorFor: (field: MonitorFormError['field']) => MonitorFormError | undefined
}) {
  const intl = useIntl()
  const hidden = values.visibility === 'hidden'
  const probed = isProbed(values.type)
  const visibilities = [
    [
      'everyone',
      intl.formatMessage({ id: 'admin.status.monitors.form.everyone', defaultMessage: 'Everyone' }),
    ],
    [
      'segments',
      intl.formatMessage({ id: 'admin.status.monitors.form.segments', defaultMessage: 'Segments' }),
    ],
    [
      'hidden',
      intl.formatMessage({ id: 'admin.status.monitors.form.hidden', defaultMessage: 'Hidden' }),
    ],
  ] as const
  return (
    <FormCard
      data-status-page-card=""
      title={intl.formatMessage({
        id: 'admin.status.monitors.form.statusPage',
        defaultMessage: 'On the status page',
      })}
      aside={
        <RadioGroup
          value={values.visibility}
          onValueChange={(v) => set('visibility', v as MonitorFormValues['visibility'])}
          aria-label={intl.formatMessage({
            id: 'admin.status.monitors.form.visibility',
            defaultMessage: 'Visibility',
          })}
          className="flex gap-0.5 rounded-lg bg-muted p-0.5"
        >
          {visibilities.map(([value, label]) => (
            <label
              key={value}
              className="cursor-pointer rounded-md px-3 py-1 text-sm text-muted-foreground has-[[data-checked]]:bg-background has-[[data-checked]]:font-medium has-[[data-checked]]:text-foreground has-[[data-checked]]:shadow-xs"
            >
              <RadioGroupItem value={value} className="sr-only" />
              {label}
            </label>
          ))}
        </RadioGroup>
      }
    >
      {hidden ? (
        <p className="text-sm text-muted-foreground">
          {intl.formatMessage({
            id: 'admin.status.monitors.form.hiddenLine',
            defaultMessage: 'Hidden: alerts only, never on the status page',
          })}
        </p>
      ) : (
        <>
          {values.visibility === 'segments' && (
            <div className="space-y-1.5">
              <Label>
                {intl.formatMessage({
                  id: 'admin.status.monitors.form.segments',
                  defaultMessage: 'Segments',
                })}
              </Label>
              <SegmentMultiSelect
                segments={segments}
                value={values.segmentIds}
                onChange={(next) => set('segmentIds', next)}
              />
              <FieldError error={errorFor('segmentIds')} />
            </div>
          )}
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="monitor-public-name">
                {intl.formatMessage({
                  id: 'admin.status.monitors.form.publicName',
                  defaultMessage: 'Name on status page',
                })}
              </Label>
              <Input
                id="monitor-public-name"
                dir="auto"
                placeholder={values.name}
                value={values.publicName}
                onChange={(e) => set('publicName', e.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label>
                {intl.formatMessage({
                  id: 'admin.status.monitors.form.group',
                  defaultMessage: 'Group',
                })}
              </Label>
              <Select
                value={values.groupId ?? '__none__'}
                onValueChange={(v) => set('groupId', v === '__none__' ? null : v)}
              >
                <SelectTrigger
                  className="w-full"
                  aria-label={intl.formatMessage({
                    id: 'admin.status.monitors.form.group',
                    defaultMessage: 'Group',
                  })}
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="__none__">
                    {intl.formatMessage({
                      id: 'admin.status.monitors.group.none',
                      defaultMessage: 'Not in a group',
                    })}
                  </SelectItem>
                  {groups.map((g) => (
                    <SelectItem key={g.id} value={g.id}>
                      <Written>{g.name}</Written>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="monitor-description">
              {intl.formatMessage({
                id: 'admin.status.monitors.form.description',
                defaultMessage: 'Description',
              })}
            </Label>
            <Input
              id="monitor-description"
              dir="auto"
              placeholder={intl.formatMessage({
                id: 'admin.status.monitors.form.descriptionHint',
                defaultMessage: 'Optional, shown as a tooltip',
              })}
              value={values.description}
              onChange={(e) => set('description', e.target.value)}
            />
          </div>
          <div className="flex flex-wrap gap-x-6 gap-y-3" data-status-page-switches="">
            <label className="flex items-center gap-2 text-sm">
              <Switch checked={values.showUptime} onCheckedChange={(c) => set('showUptime', c)} />
              {intl.formatMessage({
                id: 'admin.status.monitors.form.showUptime',
                defaultMessage: 'Show uptime bar',
              })}
            </label>
            {probed && (
              <label className="flex items-center gap-2 text-sm">
                <Switch
                  checked={values.showResponseTime}
                  onCheckedChange={(c) => set('showResponseTime', c)}
                />
                {intl.formatMessage({
                  id: 'admin.status.monitors.form.showResponseTime',
                  defaultMessage: 'Show response time on the status page',
                })}
              </label>
            )}
          </div>
        </>
      )}
    </FormCard>
  )
}

/** What visitors see while it is Down, and whether the incident posts on its own. */
function WhenDown({
  values,
  set,
  errorFor,
}: {
  values: MonitorFormValues
  set: Setter
  errorFor: (field: MonitorFormError['field']) => MonitorFormError | undefined
}) {
  const intl = useIntl()
  const title = intl.formatMessage({
    id: 'admin.status.monitors.form.whenDown',
    defaultMessage: 'When it goes Down',
  })
  const showAs = intl.formatMessage({
    id: 'admin.status.monitors.form.downStatus',
    defaultMessage: 'When down, show as',
  })
  const confirmFirst = values.publishMode === 'confirm_first'
  return (
    <FormCard data-when-down-card="" title={title}>
      <div className="grid gap-x-3 gap-y-1.5 sm:grid-cols-[9rem_minmax(0,16rem)] sm:items-center">
        <Label>{showAs}</Label>
        <Select
          value={values.downStatus}
          onValueChange={(v) => set('downStatus', v as MonitorFormValues['downStatus'])}
        >
          <SelectTrigger className="w-full" aria-label={showAs}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {DOWN_STATUSES.map((s) => (
              <SelectItem key={s} value={s}>
                <span
                  className="size-2 rounded-full"
                  style={{ backgroundColor: COMPONENT_STATUS_COLORS[s] }}
                />
                {componentStatusLabel(intl, s)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <RadioGroup
        value={values.publishMode}
        onValueChange={(v) => set('publishMode', v as MonitorFormValues['publishMode'])}
        aria-label={title}
        className="gap-3"
      >
        <label className="flex cursor-pointer items-start gap-3 text-sm">
          <RadioGroupItem value="confirm_first" className="mt-0.5" />
          <span className="min-w-0 space-y-1">
            <span className="block font-medium">
              {intl.formatMessage({
                id: 'admin.status.monitors.form.confirmFirst',
                defaultMessage: 'Confirm first',
              })}
            </span>
            <span className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
              {intl.formatMessage(
                {
                  id: 'admin.status.monitors.form.postAfter',
                  defaultMessage: 'Post after {minutes} minutes if nobody answers.',
                },
                {
                  minutes: (
                    <Input
                      key="minutes"
                      type="number"
                      min={1}
                      max={2880}
                      disabled={!confirmFirst}
                      aria-label={intl.formatMessage({
                        id: 'admin.status.monitors.form.escalation',
                        defaultMessage: 'Minutes before it posts',
                      })}
                      className="h-7 w-16 px-2 text-xs"
                      value={values.escalationMinutes}
                      onChange={(e) =>
                        set('escalationMinutes', Math.max(1, Number(e.target.value) || 1))
                      }
                    />
                  ),
                }
              )}
            </span>
          </span>
        </label>
        <label className="flex cursor-pointer items-start gap-3 text-sm">
          <RadioGroupItem value="post_automatically" className="mt-0.5" />
          <span className="min-w-0 space-y-1">
            <span className="block font-medium">
              {intl.formatMessage({
                id: 'admin.status.monitors.form.postAuto',
                defaultMessage: 'Post automatically',
              })}
            </span>
            <span className="block text-xs text-muted-foreground">
              {intl.formatMessage({
                id: 'admin.status.monitors.form.postAutoHint',
                defaultMessage:
                  'Post and email subscribers as soon as Down is confirmed. Resolves on recovery.',
              })}
            </span>
          </span>
        </label>
      </RadioGroup>
      <FieldError error={errorFor('escalationMinutes')} />
    </FormCard>
  )
}
