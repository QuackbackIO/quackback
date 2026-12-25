import { useRef, useState } from 'react'
import { useIntl } from 'react-intl'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Written } from '@/components/shared/written'
import { SegmentMultiSelect } from '@/components/admin/segments/segment-multi-select'
import { useAdminSegments } from '@/lib/client/hooks/use-segments-queries'
import { COMPONENT_STATUS_COLORS, componentStatusLabel } from '../status-admin-colors'
import {
  isProbed,
  minimumReviewMinutes,
  type MonitorFormValues,
  type MonitorVisibility,
} from './monitor-model'
import type { MonitorFields, MonitorGroupOption } from './monitor-form-types'
import { MonitorDisclosure } from './monitor-disclosure'
import { InboundFreshness } from './monitor-inbound-fields'

const DOWN_STATUSES = ['major_outage', 'partial_outage', 'degraded_performance'] as const

export function GroupPicker({
  values,
  set,
  groups,
}: Pick<MonitorFields, 'values' | 'set'> & { groups: MonitorGroupOption[] }) {
  const intl = useIntl()
  if (!groups.length) return null
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <Label htmlFor="monitor-group">
        {intl.formatMessage({ id: 'admin.status.monitors.form.group', defaultMessage: 'Group' })}
      </Label>
      <Select
        value={values.groupId ?? '__none__'}
        onValueChange={(v) => set('groupId', v === '__none__' ? null : v)}
      >
        <SelectTrigger id="monitor-group" className="w-56 min-w-0 max-w-full">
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
  )
}

type SharingProps = MonitorFields & {
  floor: number
  shareIncident: boolean
}

export function MonitorSharing(props: SharingProps) {
  const { values, set, errorFor, fieldError } = props
  const intl = useIntl()
  const visible = values.visibility !== 'hidden'
  const restricted = values.visibility === 'segments'
  const segments = useAdminSegments()
  const allowed = segments.data ?? []
  const showAudience = restricted || allowed.length > 0
  const [nameOpen, setNameOpen] = useState(!!values.publicName)
  const lastName = useRef(values.publicName)
  // Switching sharing off keeps a restricted audience, even if the roster failed to load.
  const previous = useRef<MonitorVisibility>(values.segmentIds.length ? 'segments' : 'everyone')
  const publicLabel = values.publicName.trim() || values.name.trim()
  const audienceLabel = intl.formatMessage({
    id: 'admin.status.monitors.form.visibility',
    defaultMessage: 'Visibility',
  })
  return (
    <section
      className="min-w-0 divide-y divide-border/50 rounded-lg border border-border/60 bg-card"
      data-status-page-card=""
    >
      <div className="space-y-1.5 p-3 sm:p-4">
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Switch
              id="monitor-share"
              checked={visible}
              onCheckedChange={(on) => {
                if (!on) previous.current = values.visibility
                set('visibility', on ? previous.current : 'hidden')
              }}
            />
            <Label htmlFor="monitor-share">
              {intl.formatMessage({
                id: 'admin.status.monitors.form.share',
                defaultMessage: 'Show on status page',
              })}
            </Label>
          </div>
          {visible && publicLabel && (
            <span className="min-w-0 text-xs text-muted-foreground [overflow-wrap:anywhere]">
              {intl.formatMessage(
                { id: 'admin.status.monitors.row.shownAs', defaultMessage: 'Shown as {name}' },
                { name: <Written>{publicLabel}</Written> }
              )}
            </span>
          )}
        </div>
        {!visible && (
          <p className="text-xs text-muted-foreground">
            {intl.formatMessage({
              id: 'admin.status.monitors.form.privateHint',
              defaultMessage: 'No public service or subscriber emails.',
            })}
          </p>
        )}
      </div>
      {visible && (
        <>
          <div className="space-y-3 p-3 sm:p-4">
            <div className="grid min-w-0 items-end gap-3 sm:grid-cols-2">
              {showAudience ? (
                <div className="min-w-0 space-y-1.5">
                  <Label htmlFor="monitor-audience">{audienceLabel}</Label>
                  <Select
                    value={values.visibility}
                    onValueChange={(next) => set('visibility', next as MonitorVisibility)}
                  >
                    <SelectTrigger
                      id="monitor-audience"
                      className="w-full"
                      aria-label={audienceLabel}
                      aria-invalid={!!errorFor('segmentIds')}
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="everyone">
                        {intl.formatMessage({
                          id: 'admin.status.monitors.form.everyone',
                          defaultMessage: 'Everyone',
                        })}
                      </SelectItem>
                      <SelectItem value="segments">
                        {intl.formatMessage({
                          id: 'admin.status.monitors.form.segments',
                          defaultMessage: 'Segments',
                        })}
                      </SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              ) : (
                <span className="text-sm">
                  {audienceLabel} ·{' '}
                  {intl.formatMessage({
                    id: 'admin.status.monitors.form.everyone',
                    defaultMessage: 'Everyone',
                  })}
                </span>
              )}
              <div className="min-w-0 space-y-1.5">
                {nameOpen && (
                  <>
                    <Label htmlFor="monitor-public-name">
                      {intl.formatMessage({
                        id: 'admin.status.monitors.form.publicName',
                        defaultMessage: 'Name on status page',
                      })}
                    </Label>
                    <Input
                      id="monitor-public-name"
                      dir="auto"
                      maxLength={200}
                      placeholder={values.name}
                      value={values.publicName}
                      onChange={(e) => set('publicName', e.target.value)}
                    />
                  </>
                )}
                <button
                  type="button"
                  className="text-start text-xs font-medium underline underline-offset-2"
                  aria-expanded={nameOpen}
                  onClick={() => {
                    if (nameOpen) {
                      lastName.current = values.publicName
                      set('publicName', '')
                    } else {
                      set('publicName', lastName.current)
                      requestAnimationFrame(() =>
                        document.getElementById('monitor-public-name')?.focus()
                      )
                    }
                    setNameOpen(!nameOpen)
                  }}
                >
                  {nameOpen
                    ? intl.formatMessage({
                        id: 'admin.status.monitors.form.useName',
                        defaultMessage: 'Use monitor name',
                      })
                    : intl.formatMessage({
                        id: 'admin.status.monitors.form.differentName',
                        defaultMessage: 'Use a different public name',
                      })}
                </button>
              </div>
            </div>
            {restricted && (
              <div className="space-y-1.5">
                {!!allowed.length && (
                  <SegmentMultiSelect
                    segments={allowed}
                    value={values.segmentIds}
                    onChange={(next) => set('segmentIds', next)}
                  />
                )}
                {(!allowed.length ||
                  values.segmentIds.some((id) => !allowed.some((s) => s.id === id))) && (
                  <p className="text-xs text-muted-foreground">
                    {intl.formatMessage({
                      id: 'admin.status.monitors.form.segmentUnavailable',
                      defaultMessage:
                        'Some segments are unavailable. Existing restrictions are kept.',
                    })}
                  </p>
                )}
                {fieldError('segmentIds')}
              </div>
            )}
            {values.type !== 'manual' && <Publication {...props} />}
          </div>
          {values.type === 'inbound' && <InboundFreshness {...props} />}
          <PublicDisplay {...props} />
        </>
      )}
    </section>
  )
}

function Publication({ values, set, shareIncident, floor, errorFor, fieldError }: SharingProps) {
  const intl = useIntl()
  const showAs = intl.formatMessage({
    id: 'admin.status.monitors.form.downStatus',
    defaultMessage: 'When down, show as',
  })
  const publish = intl.formatMessage({
    id: 'admin.status.monitors.page.publish',
    defaultMessage: 'Publish',
  })
  const review = values.publishMode === 'confirm_first'
  const min = minimumReviewMinutes(values, floor)
  return (
    <div className="space-y-3" data-when-down-card="">
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="min-w-0 space-y-1.5">
          <Label htmlFor="monitor-down-status">{showAs}</Label>
          <Select
            value={values.downStatus}
            onValueChange={(v) => set('downStatus', v as MonitorFormValues['downStatus'])}
          >
            <SelectTrigger id="monitor-down-status" className="w-full" aria-label={showAs}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {DOWN_STATUSES.map((status) => (
                <SelectItem key={status} value={status}>
                  <span
                    className="size-2 rounded-full"
                    style={{ backgroundColor: COMPONENT_STATUS_COLORS[status] }}
                  />
                  {componentStatusLabel(intl, status)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="min-w-0 space-y-1.5">
          <Label htmlFor="monitor-publish">{publish}</Label>
          <Select
            value={values.publishMode}
            onValueChange={(v) => set('publishMode', v as MonitorFormValues['publishMode'])}
          >
            <SelectTrigger id="monitor-publish" className="w-full" aria-label={publish}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="confirm_first">
                {intl.formatMessage({
                  id: 'admin.status.monitors.form.review',
                  defaultMessage: 'After a review window',
                })}
              </SelectItem>
              <SelectItem value="post_automatically">
                {intl.formatMessage({
                  id: 'admin.status.monitors.form.immediate',
                  defaultMessage: 'As soon as verified',
                })}
              </SelectItem>
            </SelectContent>
          </Select>
        </div>
      </div>
      {review && (
        <div className="space-y-1.5">
          <Label htmlFor="monitor-review">
            {intl.formatMessage({
              id: 'admin.status.monitors.form.escalation',
              defaultMessage: 'Minutes before it posts',
            })}
          </Label>
          <Input
            id="monitor-review"
            type="number"
            className="w-28"
            min={min}
            max={2880}
            value={values.escalationMinutes || ''}
            onChange={(e) => set('escalationMinutes', Number(e.target.value))}
            aria-invalid={!!errorFor('escalationMinutes')}
          />
          {fieldError('escalationMinutes')}
        </div>
      )}
      <div className="space-y-1 rounded-md bg-muted/60 px-3 py-2 text-xs" role="status">
        {review ? (
          <p>
            {intl.formatMessage(
              {
                id: 'admin.status.monitors.form.reviewHint',
                defaultMessage:
                  'If nobody acts, a verified failure can post after {minutes} min and email subscribers.',
              },
              { minutes: values.escalationMinutes || '…' }
            )}
          </p>
        ) : (
          <p>
            {intl.formatMessage({
              id: 'admin.status.monitors.form.postAutoHint',
              defaultMessage:
                'Post and email subscribers as soon as Down is confirmed. Resolves on recovery.',
            })}
          </p>
        )}
        {shareIncident && (
          <p>
            {intl.formatMessage({
              id: 'admin.status.monitors.groupDialog.shareIncidentHint',
              defaultMessage:
                'Monitors in this group that go down together share one incident, posted once.',
            })}
          </p>
        )}
        {values.type === 'inbound' &&
          review &&
          values.escalationMinutes > values.inbound.staleMinutes && (
            <p className="text-warning">
              {intl.formatMessage({
                id: 'admin.status.monitors.inbound.freshNeeded',
                defaultMessage:
                  'The alert expires before review ends. Another Down alert is needed for automatic posting.',
              })}
            </p>
          )}
      </div>
    </div>
  )
}

function PublicDisplay({ values, set }: MonitorFields) {
  const intl = useIntl()
  const probed = isProbed(values.type)
  const uptime = intl.formatMessage({
    id: 'admin.status.monitors.form.showUptime',
    defaultMessage: 'Show uptime bar',
  })
  const latency = intl.formatMessage({
    id: 'admin.status.monitors.form.showResponseTime',
    defaultMessage: 'Show response time on the status page',
  })
  const description = intl.formatMessage({
    id: 'admin.status.monitors.form.description',
    defaultMessage: 'Description',
  })
  const summary = [
    values.showUptime &&
      intl.formatMessage({ id: 'admin.status.monitors.form.uptime', defaultMessage: 'Uptime' }),
    probed &&
      values.showResponseTime &&
      intl.formatMessage({
        id: 'admin.status.monitors.page.responseTime',
        defaultMessage: 'Response time',
      }),
    values.description.trim() && description,
  ]
    .filter(Boolean)
    .join(' · ')
  return (
    <MonitorDisclosure
      title={intl.formatMessage({
        id: 'admin.status.monitors.form.display',
        defaultMessage: 'Public display',
      })}
      summary={
        summary ||
        intl.formatMessage({ id: 'admin.status.monitors.page.off', defaultMessage: 'Off' })
      }
    >
      <div className="flex flex-wrap gap-x-5 gap-y-3" data-status-page-switches="">
        <div className="flex items-center gap-2">
          <Switch
            id="monitor-uptime"
            checked={values.showUptime}
            onCheckedChange={(c) => set('showUptime', c)}
          />
          <Label htmlFor="monitor-uptime">{uptime}</Label>
        </div>
        {probed && (
          <div className="flex items-center gap-2">
            <Switch
              id="monitor-response"
              checked={values.showResponseTime}
              onCheckedChange={(c) => set('showResponseTime', c)}
            />
            <Label htmlFor="monitor-response">{latency}</Label>
          </div>
        )}
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="monitor-description">{description}</Label>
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
    </MonitorDisclosure>
  )
}
