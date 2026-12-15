/** Monitor setup. Keep the active check and its consequences visible. */
import { useEffect, useLayoutEffect, useReducer, useRef, useState } from 'react'
import {
  GlobeAltIcon,
  ServerStackIcon,
  ServerIcon,
  HeartIcon,
  ArrowDownTrayIcon,
  HandRaisedIcon,
  ClockIcon,
} from '@heroicons/react/20/solid'
import { MonitorDisclosure } from './monitor-disclosure'
import type { MonitorFields, MonitorGroupOption } from './monitor-form-types'
import { MonitorSharing, GroupPicker } from './monitor-sharing'
import { monitorReadError } from './monitor-load-error'
import { HttpRequestFields } from './monitor-http-request'
import { TeamAlerts } from './monitor-form-alerts'
import { useQuery } from '@tanstack/react-query'
import { Link, useNavigate } from '@tanstack/react-router'
import { useIntl, type IntlShape } from 'react-intl'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Checkbox } from '@/components/ui/checkbox'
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
import { StatusNoAccess, useStatusAccess } from '../status-access'
import { PlanLine } from './monitors-list-view'
import { MonitorAudience, exactDuration, failedLine, typeLabel } from './monitor-labels'
import {
  emptyMonitorForm,
  formFromComponent,
  graceUnit,
  intervalChoices,
  isHttpCheck,
  isProbed,
  minimumReviewMinutes,
  monitorEdits,
  suggestedMonitorName,
  sameRecipients,
  validateProbe,
  sameJson,
  needsNewSecrets,
  checkChanges,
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
import { DnsServerField, DnsCheckFields, PortCheckFields } from './monitor-check-fields'
import { InboundAlertFields, inboundErrorMessage } from './monitor-inbound-fields'
import { MonitorLocationsField } from './monitor-locations-field'
import { locationsOffered } from './monitor-locations'

const TYPES = [
  ['http', GlobeAltIcon],
  ['port', ServerStackIcon],
  ['dns', ServerIcon],
  ['heartbeat', HeartIcon],
  ['inbound', ArrowDownTrayIcon],
  ['manual', HandRaisedIcon],
] as const
const FALLBACK_FLOOR = 60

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
  const readError = monitorReadError(components, health)
  if (!components.data || !health.data) {
    if (readError) return <div className="max-w-3xl p-4">{readError}</div>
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
  if (monitorId && !original) return readError ?? <MonitorNotFound />
  return (
    <MonitorForm
      key={monitorId ?? 'new'}
      readError={readError}
      original={original}
      groups={components.data.groups.map((g) => ({
        id: g.id,
        name: g.name,
        shareIncident: g.shareIncident,
      }))}
      health={health.data}
      defaultGroupId={defaultGroupId}
    />
  )
}

export function MonitorForm({
  original: initial,
  readError,
  groups,
  health,
  defaultGroupId,
}: {
  original: StatusComponentAdmin | null
  readError?: React.ReactNode
  groups: MonitorGroupOption[]
  health: StatusMonitorHealthList | undefined
  defaultGroupId: string | null
}) {
  // The page is keyed by monitor id. Compare with the same snapshot even
  // if the cached list refreshes while the user is editing.
  const [original] = useState(initial)
  const intl = useIntl()
  const navigate = useNavigate()
  const create = useCreateStatusComponent()
  const update = useUpdateStatusComponent()
  const testNow = useTestStatusMonitorNow()
  const floor = health?.limits.minIntervalSeconds ?? FALLBACK_FLOOR
  const locations = health?.locations ?? []
  const maxLocations = health?.limits.maxLocations ?? null
  const offersLocations = locationsOffered(locations, maxLocations)
  const max = health?.limits.maxMonitors
  const atLimit =
    max != null &&
    (health?.limits.usedMonitors ?? 0) >= max &&
    (!original || original.checkType === 'manual')
  const [draft, setDraft] = useState<MonitorFormValues>(() => {
    const start = original
      ? formFromComponent(original, floor)
      : emptyMonitorForm(floor, defaultGroupId)
    if (!original && atLimit) {
      start.type = 'manual'
      start.visibility = 'everyone'
    }
    return start
  })
  const [linked, setLinked] = useState(() => sameRecipients(draft.downAlerts, draft.upAlerts))
  const splitBefore = useRef(!linked)
  const nameEdited = useRef(!!original)
  const visibilityEdited = useRef(!!original)
  const windowEdited = useRef(!!original)
  const websiteType = useRef<'http' | 'keyword'>(draft.type === 'keyword' ? 'keyword' : 'http')
  const values = linked ? { ...draft, upAlerts: draft.downAlerts } : draft
  const [attempt, setAttempt] = useState<'test' | 'save' | null>(null)
  const [focusAttempt, focusErrors] = useReducer((n: number) => n + 1, 0)
  const form = useRef<HTMLFormElement>(null)
  const [pingUrl, setPingUrl] = useState<{
    url: string
    id: string
    kind: 'ping' | 'webhook'
  } | null>(null)

  function set<K extends keyof MonitorFormValues>(key: K, value: MonitorFormValues[K]) {
    if (key === 'name') nameEdited.current = true
    if (key === 'visibility') visibilityEdited.current = true
    if (key === 'escalationMinutes') windowEdited.current = true
    if (key === 'type') {
      setAttempt(null)
      if (value === 'http' || value === 'keyword') websiteType.current = value
    }
    const next = { ...draft, [key]: value }
    if (key === 'type' && !visibilityEdited.current)
      next.visibility = next.type === 'manual' ? 'everyone' : 'hidden'
    if (key === 'type' && next.type === 'keyword' && next.method === 'HEAD') next.method = 'GET'
    if (!nameEdited.current && (key === 'url' || key === 'host' || key === 'type'))
      next.name = suggestedMonitorName(next)
    if (!windowEdited.current && (key === 'type' || key === 'intervalSeconds')) {
      next.escalationMinutes = Math.max(10, minimumReviewMinutes(next, floor))
    }
    setDraft(next)
  }

  function linkRecipients(link: boolean) {
    if (!link && !splitBefore.current) {
      set('upAlerts', draft.downAlerts)
      splitBefore.current = true
    }
    setLinked(link)
  }

  const probeErrors = validateProbe(values, original)
  const errors =
    attempt === 'save'
      ? validateMonitorForm(values, floor, original)
      : attempt === 'test'
        ? probeErrors
        : []
  const errorFor = (field: MonitorFormError['field']) => errors.find((e) => e.field === field)
  const probed = isProbed(values.type)
  const checked = values.type !== 'manual'
  const interval = checked && values.type !== 'inbound'
  const pending = create.isPending || update.isPending
  const testInput = testInputFromForm(values, original)
  const obsolete = !!testNow.variables && !sameJson(testInput, testNow.variables)
  const [testExpired, expire] = useState(false)
  const resetTest = testNow.reset
  useEffect(() => {
    if (obsolete) {
      // Detach even an in-flight response. Returning to a previous URL still needs a fresh test.
      resetTest()
      expire(true)
    }
  }, [obsolete, resetTest])
  useLayoutEffect(() => {
    if (focusAttempt === 0) return
    const first = form.current?.querySelector<HTMLElement>('[aria-invalid="true"]:not([disabled])')
    first?.focus({ preventScroll: true })
    first?.scrollIntoView?.({ block: 'center' })
  }, [focusAttempt])

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    if (pending || !!pingUrl || (atLimit && checked)) return
    setAttempt('save')
    if (validateMonitorForm(values, floor, original).length) {
      focusErrors()
      return
    }
    const payload = toSavePayload(values, original, floor, { locations: offersLocations })
    try {
      if (original) {
        showOrLeave(await update.mutateAsync(monitorEdits(payload, original)))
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
    if (testNow.isPending) return
    if (!testInput) {
      setAttempt('test')
      focusErrors()
      return
    }
    expire(false)
    testNow.mutate(testInput, { onError: (error) => toastError(error, failedLine(intl)) })
  }
  const fields: MonitorFields = {
    values,
    set,
    errorFor,
    fieldError: (field) => (errorFor(field) ? <FieldError error={errorFor(field)} /> : null),
  }
  const checkFieldProps = {
    ...fields,
    canTest: !testNow.isPending,
    onTest: runTest,
    testResult: obsolete ? undefined : testNow.data,
  }
  const title = original
    ? intl.formatMessage({
        id: 'admin.status.monitors.form.editTitle',
        defaultMessage: 'Edit monitor',
      })
    : intl.formatMessage({ id: 'admin.status.monitors.new', defaultMessage: 'New monitor' })
  const showHint = probed && !offersLocations && !!health?.locationLabel
  const website = isHttpCheck(values.type)
  const type = website ? 'http' : values.type
  return (
    <form
      ref={form}
      onSubmit={submit}
      noValidate
      className="@container flex w-full min-w-0 max-w-3xl flex-col gap-3 px-3 pt-3 pb-4 [overflow-wrap:anywhere] sm:gap-4 sm:px-6 sm:pt-4 sm:pb-10"
    >
      <PageHeader
        title={title}
        badge={<MonitorAudience visibility={values.visibility} />}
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

      {readError}
      <section
        data-check-card=""
        className="min-w-0 divide-y divide-border/50 rounded-lg border border-border/60 bg-card"
      >
        <div className="min-w-0 space-y-4 p-3 sm:p-4">
          <div className="space-y-2">
            {(!atLimit || checked) && (
              <RadioGroup
                value={type}
                onValueChange={(next) =>
                  set('type', next === 'http' ? websiteType.current : (next as MonitorType))
                }
                aria-label={intl.formatMessage({
                  id: 'admin.status.monitors.form.type',
                  defaultMessage: 'Monitor type',
                })}
                className="grid grid-cols-2 gap-0.5 rounded-lg bg-muted p-0.5 @xs:grid-cols-3 @2xl:grid-cols-[1.5fr_1fr_0.8fr_1.15fr_1.15fr_1fr]"
              >
                {TYPES.map(([id, Icon]) => (
                  <label
                    key={id}
                    data-type-tile={id}
                    className="flex min-h-9 min-w-0 cursor-pointer items-center justify-center gap-1.5 rounded-md px-1 py-1 text-center text-[13px] text-muted-foreground has-[[data-checked]]:bg-background has-[[data-checked]]:font-medium has-[[data-checked]]:text-foreground has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring"
                  >
                    <RadioGroupItem
                      value={id}
                      disabled={atLimit && id !== 'manual'}
                      className="sr-only"
                    />
                    <Icon aria-hidden="true" className="hidden size-4 shrink-0 @md:block" />
                    <span className="min-w-0 [overflow-wrap:anywhere]">
                      {id === 'http'
                        ? intl.formatMessage({
                            id: 'admin.status.monitors.form.website',
                            defaultMessage: 'Website / API',
                          })
                        : id === 'port'
                          ? intl.formatMessage({
                              id: 'admin.status.monitors.form.tcp',
                              defaultMessage: 'TCP port',
                            })
                          : id === 'manual'
                            ? intl.formatMessage({
                                id: 'admin.status.monitors.form.manual',
                                defaultMessage: 'Manual',
                              })
                            : typeLabel(intl, id)}
                    </span>
                  </label>
                ))}
              </RadioGroup>
            )}
            <PlanLine health={health} />
            {atLimit && max !== 0 && (
              <p className="text-xs text-muted-foreground">
                {intl.formatMessage({
                  id: 'admin.status.monitors.form.full',
                  defaultMessage:
                    'Paused and team-only checks count towards the limit. You can still add a manual service.',
                })}
              </p>
            )}
            {values.type === 'manual' && (
              <p className="text-xs text-muted-foreground">
                {intl.formatMessage({
                  id: 'admin.status.monitors.hint.manual',
                  defaultMessage: 'You set the status',
                })}
              </p>
            )}
            {values.type === 'inbound' && (
              <p className="text-xs text-muted-foreground">
                {intl.formatMessage({
                  id: 'admin.status.monitors.hint.inbound',
                  defaultMessage:
                    'Your monitoring tool sends Down and Up alerts to Quackback by HTTP POST.',
                })}
              </p>
            )}
          </div>
          {values.type === 'port' && <PortCheckFields {...checkFieldProps} />}
          {values.type === 'dns' && <DnsCheckFields {...checkFieldProps} />}
          {isHttpCheck(values.type) && (
            <div className="space-y-1.5">
              <Label htmlFor="monitor-url">
                {intl.formatMessage({
                  id: 'admin.status.monitors.form.url',
                  defaultMessage: 'URL',
                })}
              </Label>
              <div className="flex min-w-0 flex-wrap gap-2 @md:flex-nowrap">
                <Input
                  id="monitor-url"
                  type="url"
                  dir="ltr"
                  spellCheck={false}
                  autoComplete="off"
                  className="min-w-0 flex-1 basis-48"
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
                  disabled={testNow.isPending}
                >
                  {intl.formatMessage({
                    id: 'admin.status.monitors.testNow',
                    defaultMessage: 'Test now',
                  })}
                </Button>
              </div>
              <FieldError error={errorFor('url')} />
              <TestNowResult response={checkFieldProps.testResult} />
            </div>
          )}

          {probed && testExpired && (
            <p role="status" className="text-xs text-muted-foreground">
              {intl.formatMessage({
                id: 'admin.status.monitors.form.testExpired',
                defaultMessage: 'Check changed. Test again for a new result.',
              })}
            </p>
          )}
          <div className={cn('grid gap-3', interval && 'sm:grid-cols-[minmax(0,1fr)_14rem]')}>
            <div className="space-y-1.5">
              <Label htmlFor="monitor-name">
                {intl.formatMessage({
                  id: 'admin.status.monitors.form.name',
                  defaultMessage: 'Friendly name',
                })}
              </Label>
              <Input
                id="monitor-name"
                maxLength={200}
                dir="auto"
                value={values.name}
                onChange={(e) => set('name', e.target.value)}
                aria-invalid={!!errorFor('name')}
              />
              <FieldError error={errorFor('name')} />
            </div>
            {interval && (
              <div className="space-y-1.5">
                <Label htmlFor="monitor-interval">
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
                  <SelectTrigger id="monitor-interval" className="w-full">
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
                          { duration: exactDuration(intl, s) }
                        )}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {showHint && (
                  <p className="text-xs text-muted-foreground" data-checked-from="">
                    {intl.formatMessage(
                      {
                        id: 'admin.status.monitors.form.checkedFrom',
                        defaultMessage: 'From {location}',
                      },
                      { location: health?.locationLabel }
                    )}
                  </p>
                )}
              </div>
            )}
          </div>

          {website && (
            <>
              <div className="flex items-center gap-2 text-sm">
                <Checkbox
                  id="monitor-content"
                  checked={values.type === 'keyword'}
                  onCheckedChange={(on) => set('type', on ? 'keyword' : 'http')}
                />
                <label htmlFor="monitor-content">
                  {intl.formatMessage({
                    id: 'admin.status.monitors.form.textCheck',
                    defaultMessage: 'Check for text on the page',
                  })}
                </label>
              </div>
              {values.method === 'HEAD' && (
                <p className="text-xs text-muted-foreground">
                  {intl.formatMessage({
                    id: 'admin.status.monitors.form.textGet',
                    defaultMessage: 'Checking text switches HEAD to GET.',
                  })}
                </p>
              )}
              {values.method === 'POST' && (
                <p className="text-xs text-warning">
                  {intl.formatMessage({
                    id: 'admin.status.monitors.form.postWarning',
                    defaultMessage: 'Tests and scheduled checks both send POST requests.',
                  })}
                </p>
              )}
            </>
          )}
          {values.type === 'keyword' && (
            <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_12rem]">
              <div className="space-y-1.5">
                <Label htmlFor="monitor-keyword">
                  {intl.formatMessage({
                    id: 'admin.status.monitors.form.keyword',
                    defaultMessage: 'Keyword',
                  })}
                </Label>
                <Input
                  id="monitor-keyword"
                  maxLength={512}
                  dir="auto"
                  value={values.keywordText}
                  onChange={(e) => set('keywordText', e.target.value)}
                  aria-invalid={!!errorFor('keywordText')}
                />
                <FieldError error={errorFor('keywordText')} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="monitor-match">
                  {intl.formatMessage({
                    id: 'admin.status.monitors.form.keywordMode',
                    defaultMessage: 'Up when the page',
                  })}
                </Label>
                <Select
                  value={values.keywordMode}
                  onValueChange={(v) => set('keywordMode', v as 'present' | 'absent')}
                >
                  <SelectTrigger id="monitor-match" className="w-full">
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
              fieldError={fields.fieldError}
            />
          )}
        </div>
        {website && (
          <HttpRequestFields
            {...fields}
            original={original}
            onHeaders={(headers) => setDraft((prev) => ({ ...prev, ...headers }))}
          />
        )}
        {values.type === 'dns' && <DnsServerField {...fields} />}
        {values.type === 'heartbeat' && <GracePeriod {...fields} original={original} />}
        {probed && offersLocations && (
          <MonitorLocationsField
            locations={locations}
            maxLocations={maxLocations}
            checkSources={values.checkSources}
            downQuorum={values.downQuorum}
            onChange={(next) => setDraft((v) => ({ ...v, ...next }))}
          />
        )}
      </section>
      {checked && (
        <TeamAlerts
          {...fields}
          linked={linked}
          onLink={linkRecipients}
          warningDays={original?.checkConfig?.certExpiryWarnDays}
        />
      )}
      <MonitorSharing
        {...fields}
        floor={floor}
        shareIncident={!!groups.find((g) => g.id === values.groupId)?.shareIncident}
      />
      <GroupPicker {...fields} groups={groups} />
      {original && <EditImpact original={original} values={values} floor={floor} />}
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
        <Button type="submit" disabled={pending || !!pingUrl || (atLimit && checked)}>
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

export function errorMessage(intl: IntlShape, error: MonitorFormError): string {
  if (error.code === 'range')
    return intl.formatMessage(
      {
        id: 'admin.status.monitors.error.range',
        defaultMessage: 'Enter a value between {min} and {max}.',
      },
      { min: error.min, max: error.max }
    )
  switch (error.field) {
    case 'headers':
      return intl.formatMessage({
        id: 'admin.status.monitors.error.header',
        defaultMessage: 'Enter a valid header name or remove the row.',
      })
    case 'inboundTimestampHeader':
      return intl.formatMessage({
        id: 'admin.status.monitors.error.timestamp',
        defaultMessage: 'Use a separate header for the timestamp.',
      })
    case 'inboundMessagePath':
    case 'inboundAlertIdPath':
      return intl.formatMessage({
        id: 'admin.status.monitors.error.path',
        defaultMessage: 'Enter a valid field path.',
      })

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
      if (error.code === 'domain') {
        return intl.formatMessage({
          id: 'admin.status.monitors.error.domain',
          defaultMessage: 'Enter a domain name, such as help.acme.com.',
        })
      }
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

function GracePeriod({
  values,
  set,
  fieldError,
  errorFor,
  original,
}: MonitorFields & { original: StatusComponentAdmin | null }) {
  const intl = useIntl()
  const unit = graceUnit(original)
  const automatic = values.graceSeconds === null
  const fallback = Math.max(60, Math.ceil(values.intervalSeconds / 10))
  const duration = exactDuration(intl, values.graceSeconds ?? fallback)
  const title = intl.formatMessage({
    id: 'admin.status.monitors.form.grace',
    defaultMessage: 'Grace period',
  })
  const summary = automatic
    ? intl.formatMessage(
        { id: 'admin.status.monitors.form.graceAuto', defaultMessage: 'Automatic · {duration}' },
        { duration }
      )
    : duration
  return (
    <MonitorDisclosure
      title={title}
      summary={summary}
      icon={<ClockIcon className="size-4" />}
      invalid={!!errorFor('graceSeconds')}
    >
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <Label htmlFor="monitor-grace">{title}</Label>
        <Input
          id="monitor-grace"
          type="number"
          min={60 / unit}
          max={86400 / unit}
          step="any"
          className="w-24"
          value={values.graceSeconds === null ? '' : values.graceSeconds / unit}
          placeholder={fallback % unit === 0 ? String(fallback / unit) : undefined}
          onChange={(e) =>
            set('graceSeconds', e.target.value ? Number(e.target.value) * unit : null)
          }
          aria-invalid={!!errorFor('graceSeconds')}
        />
        <span className="text-muted-foreground">
          {unit === 1
            ? intl.formatMessage({
                id: 'admin.status.monitors.form.seconds',
                defaultMessage: 'seconds',
              })
            : intl.formatMessage({
                id: 'admin.status.monitors.form.minutes',
                defaultMessage: 'minutes',
              })}
        </span>
      </div>
      {fieldError('graceSeconds')}
      <p className="text-xs text-muted-foreground">
        {intl.formatMessage({
          id: 'admin.status.monitors.form.graceHint',
          defaultMessage: 'Leave blank for 10% of the interval, with a one-minute minimum.',
        })}
      </p>
    </MonitorDisclosure>
  )
}

function EditImpact({
  values,
  original,
  floor,
}: {
  values: MonitorFormValues
  original: StatusComponentAdmin
  floor: number
}) {
  const intl = useIntl()
  const changed = checkChanges(original, values, floor)
  const lostUrl =
    (original.checkType === 'inbound' || original.checkType === 'heartbeat') &&
    original.checkType !== values.type
  const hadSigning = original.checkType === 'inbound' && original.inboundAlert?.hasSigningSecret
  const losesSigning = hadSigning && (values.type !== 'inbound' || !values.inbound.signed)
  const storedHeaders =
    original.checkConfig?.secretHeaderNames ?? original.retainedHttpAuth?.secretHeaderNames
  const removedSecret = storedHeaders?.some(
    (name) =>
      values.type === 'port' ||
      values.type === 'dns' ||
      (isHttpCheck(values.type) &&
        !values.secretHeaders.some((h) => h.name.toLowerCase() === name.toLowerCase()))
  )
  const wider =
    values.visibility !== 'hidden' &&
    (original.visibility === 'hidden' ||
      (original.visibility === 'segments' &&
        (values.visibility === 'everyone' ||
          values.segmentIds.some((id) => !original.segmentIds.includes(id)))))
  const messages = [
    lostUrl &&
      intl.formatMessage({
        id: 'admin.status.monitors.form.revokeUrl',
        defaultMessage: 'The current private URL will stop working.',
      }),
    (losesSigning || removedSecret) &&
      intl.formatMessage({
        id: 'admin.status.monitors.form.dropSecret',
        defaultMessage: 'Saving will remove stored credentials.',
      }),
    needsNewSecrets(values, original) &&
      values.secretHeaders.some((h) => h.stored && !h.value) &&
      intl.formatMessage({
        id: 'admin.status.monitors.form.reenterSecrets',
        defaultMessage: 'Enter the secret headers again for the new site.',
      }),
    changed &&
      (!original.pausedAt || values.type === 'manual') &&
      (values.type === 'manual'
        ? intl.formatMessage({
            id: 'admin.status.monitors.form.stopCheck',
            defaultMessage: 'Checks will stop and the manual status will apply.',
          })
        : intl.formatMessage({
            id: 'admin.status.monitors.form.resetHealth',
            defaultMessage: 'This check will return to Pending until the next result.',
          })),
    changed &&
      original.checkType !== 'manual' &&
      intl.formatMessage({
        id: 'admin.status.monitors.form.closeDowntime',
        defaultMessage: 'Any open, unpublished downtime will close.',
      }),
    wider &&
      intl.formatMessage({
        id: 'admin.status.monitors.form.wider',
        defaultMessage: 'This service will be visible to a wider audience.',
      }),
  ].filter(Boolean)
  if (!messages.length) return null
  return (
    <p role="status" className="rounded-lg bg-warning/10 p-3 text-sm">
      {messages.join(' ')}
    </p>
  )
}
