/**
 * The status subject in the builder: its trigger names, its trigger's
 * monitor, group and impact filters, and the editors for its actions. A
 * status workflow is about a monitor or an incident, never a conversation
 * (lib/shared/workflow-trigger-types.ts), so these replace the conversation
 * trigger's channels, cap, send window and audience.
 *
 * The monitor and chat app lists load here, when the editor opens, never in
 * a route loader.
 */
import { useQuery } from '@tanstack/react-query'
import { useIntl, type IntlShape } from 'react-intl'
import { cn } from '@/lib/shared/utils'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { statusComponentQueries } from '@/lib/client/queries/status'
import { listWorkflowChatAppsFn } from '@/lib/server/functions/workflow-chat-apps'
import {
  MAX_STATUS_SNOOZE_MINUTES,
  MAX_STATUS_UPDATE_BODY_LENGTH,
  STATUS_TRIGGER_IMPACTS,
  type StatusTriggerFilter,
  type StatusTriggerType,
} from '@/lib/shared/workflow-trigger-types'
import type { TriggerSettingsDraft } from '../use-workflow-builder'
import { useWorkflowEntities } from '../entities'
import { ClampedIntInput, Field } from './shared'
import { ACTION_MESSAGES, type ActionType, type GraphAction } from '../../workflow-graph'

type StatusAction = Extract<
  GraphAction,
  {
    type:
      | 'notify_team'
      | 'post_to_chat'
      | 'post_status_incident'
      | 'snooze_status_incident'
      | 'add_status_incident_update'
  }
>

const STATUS_ACTION_TYPE_SET: ReadonlySet<string> = new Set([
  'notify_team',
  'post_to_chat',
  'post_status_incident',
  'snooze_status_incident',
  'add_status_incident_update',
])

export function isStatusAction(action: GraphAction): action is StatusAction {
  return STATUS_ACTION_TYPE_SET.has(action.type)
}

/** A status trigger's name, in the reader's language. */
export function statusTriggerLabel(intl: IntlShape, type: StatusTriggerType): string {
  switch (type) {
    case 'status.monitor_down':
      return intl.formatMessage({
        id: 'automation.builder.status.trigger.monitorDown',
        defaultMessage: 'Monitor went down',
      })
    case 'status.monitor_up':
      return intl.formatMessage({
        id: 'automation.builder.status.trigger.monitorUp',
        defaultMessage: 'Monitor recovered',
      })
    case 'status.incident_posted':
      return intl.formatMessage({
        id: 'automation.builder.status.trigger.incidentPosted',
        defaultMessage: 'Incident posted',
      })
    case 'status.incident_resolved':
      return intl.formatMessage({
        id: 'automation.builder.status.trigger.incidentResolved',
        defaultMessage: 'Incident resolved',
      })
  }
}

function statusTriggerDescription(intl: IntlShape, type: StatusTriggerType): string {
  switch (type) {
    case 'status.monitor_down':
      return intl.formatMessage({
        id: 'automation.builder.status.trigger.monitorDown.description',
        defaultMessage:
          'Runs when a monitor is confirmed down, before or after its incident is posted. Hidden monitors count too.',
      })
    case 'status.monitor_up':
      return intl.formatMessage({
        id: 'automation.builder.status.trigger.monitorUp.description',
        defaultMessage: 'Runs when a monitor that was down is up again.',
      })
    case 'status.incident_posted':
      return intl.formatMessage({
        id: 'automation.builder.status.trigger.incidentPosted.description',
        defaultMessage: 'Runs when an incident goes up on the status page.',
      })
    case 'status.incident_resolved':
      return intl.formatMessage({
        id: 'automation.builder.status.trigger.incidentResolved.description',
        defaultMessage: 'Runs when an incident is resolved.',
      })
  }
}

/** An action's name, in the reader's language for the status actions. */
export function actionLabel(intl: IntlShape, type: ActionType): string {
  switch (type) {
    case 'notify_team':
      return intl.formatMessage({
        id: 'automation.builder.status.action.notifyTeam',
        defaultMessage: 'Notify teammates',
      })
    case 'post_to_chat':
      return intl.formatMessage({
        id: 'automation.builder.status.action.postToChat',
        defaultMessage: 'Post to a chat channel',
      })
    case 'post_status_incident':
      return intl.formatMessage({
        id: 'automation.builder.status.action.postIncident',
        defaultMessage: 'Post the incident',
      })
    case 'snooze_status_incident':
      return intl.formatMessage({
        id: 'automation.builder.status.action.snoozeIncident',
        defaultMessage: 'Snooze the incident',
      })
    case 'add_status_incident_update':
      return intl.formatMessage({
        id: 'automation.builder.status.action.addUpdate',
        defaultMessage: 'Add an incident update',
      })
    default:
      return intl.formatMessage(ACTION_MESSAGES[type])
  }
}

function impactLabel(intl: IntlShape, impact: (typeof STATUS_TRIGGER_IMPACTS)[number]): string {
  switch (impact) {
    case 'none':
      return intl.formatMessage({
        id: 'automation.builder.status.impact.none',
        defaultMessage: 'No impact',
      })
    case 'minor':
      return intl.formatMessage({
        id: 'automation.builder.status.impact.minor',
        defaultMessage: 'Minor',
      })
    case 'major':
      return intl.formatMessage({
        id: 'automation.builder.status.impact.major',
        defaultMessage: 'Major',
      })
    case 'critical':
      return intl.formatMessage({
        id: 'automation.builder.status.impact.critical',
        defaultMessage: 'Critical',
      })
  }
}

export function CheckList({
  items,
  selected,
  onToggle,
}: {
  items: readonly { id: string; label: string }[]
  selected: readonly string[]
  onToggle: (id: string, checked: boolean) => void
}) {
  return (
    <div className="max-h-48 space-y-1 overflow-y-auto">
      {items.map((item) => {
        const checked = selected.includes(item.id)
        return (
          <label
            key={item.id}
            className={cn(
              'flex cursor-pointer items-center gap-2 rounded-md border px-2.5 py-1.5 text-xs',
              checked ? 'border-primary bg-primary/5' : 'hover:bg-muted/40'
            )}
          >
            <input
              type="checkbox"
              checked={checked}
              onChange={(e) => onToggle(item.id, e.target.checked)}
              className="size-3.5 accent-primary"
            />
            <span className="truncate">{item.label}</span>
          </label>
        )
      })}
    </div>
  )
}

export const toggled = (list: readonly string[], id: string, checked: boolean) =>
  checked ? [...list, id] : list.filter((v) => v !== id)

/** The status trigger's description and its monitor, group and impact filters. */
export function StatusTriggerFields({
  triggerType,
  triggerSettings,
  onChangeTriggerSettings,
}: {
  triggerType: StatusTriggerType
  triggerSettings: TriggerSettingsDraft
  onChangeTriggerSettings: (v: TriggerSettingsDraft) => void
}) {
  const intl = useIntl()
  const choices = useQuery(statusComponentQueries.choices())
  const filter = (triggerSettings.status as StatusTriggerFilter | undefined) ?? {}

  const setFilter = (key: keyof StatusTriggerFilter, values: string[]) => {
    const next = { ...filter, [key]: values }
    if (values.length === 0) delete next[key]
    const { status: _old, ...rest } = triggerSettings
    onChangeTriggerSettings(
      Object.keys(next).length === 0
        ? (rest as TriggerSettingsDraft)
        : { ...triggerSettings, status: next }
    )
  }

  const groups = choices.data?.groups ?? []
  const monitors = [...groups.flatMap((g) => g.components), ...(choices.data?.ungrouped ?? [])].map(
    (c) => ({ id: c.id as string, label: c.name })
  )

  return (
    <>
      <p className="-mt-3 text-[11px] text-muted-foreground">
        {statusTriggerDescription(intl, triggerType)}
      </p>
      {choices.isError ? (
        <p className="text-[11px] text-muted-foreground">
          {intl.formatMessage({
            id: 'automation.builder.status.monitorsUnavailable',
            defaultMessage: 'You need to be able to publish on the status page to choose monitors.',
          })}
        </p>
      ) : (
        <>
          <Field
            label={intl.formatMessage({
              id: 'automation.builder.status.monitors',
              defaultMessage: 'Monitors',
            })}
          >
            <CheckList
              items={monitors}
              selected={filter.monitorIds ?? []}
              onToggle={(id, checked) =>
                setFilter('monitorIds', toggled(filter.monitorIds ?? [], id, checked))
              }
            />
          </Field>
          {groups.length > 0 && (
            <Field
              label={intl.formatMessage({
                id: 'automation.builder.status.groups',
                defaultMessage: 'Groups',
              })}
            >
              <CheckList
                items={groups.map((g) => ({ id: g.id as string, label: g.name }))}
                selected={filter.groupIds ?? []}
                onToggle={(id, checked) =>
                  setFilter('groupIds', toggled(filter.groupIds ?? [], id, checked))
                }
              />
            </Field>
          )}
        </>
      )}
      <Field
        label={intl.formatMessage({
          id: 'automation.builder.status.impact',
          defaultMessage: 'Impact',
        })}
      >
        <CheckList
          items={STATUS_TRIGGER_IMPACTS.map((impact) => ({
            id: impact,
            label: impactLabel(intl, impact),
          }))}
          selected={filter.impacts ?? []}
          onToggle={(id, checked) =>
            setFilter('impacts', toggled(filter.impacts ?? [], id, checked))
          }
        />
      </Field>
      <p className="text-[11px] text-muted-foreground">
        {intl.formatMessage({
          id: 'automation.builder.status.filtersHint',
          defaultMessage: 'Nothing chosen in a list means any. Runs in the background.',
        })}
      </p>
    </>
  )
}

const INCIDENT_STATUSES = ['investigating', 'identified', 'monitoring', 'resolved'] as const

function incidentStatusLabel(intl: IntlShape, status: (typeof INCIDENT_STATUSES)[number]): string {
  switch (status) {
    case 'investigating':
      return intl.formatMessage({
        id: 'automation.builder.status.incidentStatus.investigating',
        defaultMessage: 'Investigating',
      })
    case 'identified':
      return intl.formatMessage({
        id: 'automation.builder.status.incidentStatus.identified',
        defaultMessage: 'Identified',
      })
    case 'monitoring':
      return intl.formatMessage({
        id: 'automation.builder.status.incidentStatus.monitoring',
        defaultMessage: 'Monitoring',
      })
    case 'resolved':
      return intl.formatMessage({
        id: 'automation.builder.status.incidentStatus.resolved',
        defaultMessage: 'Resolved',
      })
  }
}

function capitalize(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1)
}

function ChatStepFields({
  action,
  onChange,
}: {
  action: Extract<StatusAction, { type: 'post_to_chat' }>
  onChange: (action: GraphAction) => void
}) {
  const intl = useIntl()
  const apps = useQuery({
    queryKey: ['workflows', 'chat-apps'],
    queryFn: () => listWorkflowChatAppsFn(),
    staleTime: 60 * 1000,
  })
  const app = apps.data?.find((a) => a.integrationId === action.integrationId)
  const listId = `chat-channels-${action.integrationId || 'none'}`

  if (apps.isError || (apps.data && apps.data.length === 0)) {
    return (
      <p className="text-[11px] text-muted-foreground">
        {intl.formatMessage({
          id: 'automation.builder.status.chat.none',
          defaultMessage:
            'Connect Slack, Discord, Teams or ntfy in Settings > Integrations to post to a channel.',
        })}
      </p>
    )
  }

  return (
    <>
      <Field
        label={intl.formatMessage({
          id: 'automation.builder.status.chat.app',
          defaultMessage: 'App',
        })}
      >
        <Select
          value={action.integrationId || undefined}
          onValueChange={(integrationId) => onChange({ ...action, integrationId, channelId: '' })}
        >
          <SelectTrigger size="sm" className="w-full">
            <SelectValue
              placeholder={intl.formatMessage({
                id: 'automation.builder.status.chat.chooseApp',
                defaultMessage: 'Choose an app',
              })}
            />
          </SelectTrigger>
          <SelectContent>
            {(apps.data ?? []).map((a) => (
              <SelectItem key={a.integrationId} value={a.integrationId}>
                {capitalize(a.type)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </Field>
      <Field
        label={intl.formatMessage({
          id: 'automation.builder.status.chat.channel',
          defaultMessage: 'Channel ID',
        })}
      >
        <Input
          value={action.channelId}
          list={listId}
          disabled={!action.integrationId}
          onChange={(e) => onChange({ ...action, channelId: e.target.value.trim() })}
          className="h-8 text-sm"
        />
        <datalist id={listId}>
          {(app?.channels ?? []).map((c) => (
            <option key={c} value={c} />
          ))}
        </datalist>
      </Field>
    </>
  )
}

/** The editor for one status action's settings. */
export function StatusActionFields({
  action,
  onChange,
}: {
  action: StatusAction
  onChange: (action: GraphAction) => void
}) {
  const intl = useIntl()
  const { members } = useWorkflowEntities()

  switch (action.type) {
    case 'notify_team':
      return (
        <Field
          label={intl.formatMessage({
            id: 'automation.builder.status.notify.teammates',
            defaultMessage: 'Teammates',
          })}
        >
          <CheckList
            items={members.map((m) => ({ id: m.id, label: m.name }))}
            selected={action.principalIds}
            onToggle={(id, checked) =>
              onChange({ ...action, principalIds: toggled(action.principalIds, id, checked) })
            }
          />
          <p className="mt-1 text-[11px] text-muted-foreground">
            {intl.formatMessage({
              id: 'automation.builder.status.notify.hint',
              defaultMessage: 'Only teammates who manage or publish the status page are notified.',
            })}
          </p>
        </Field>
      )
    case 'post_to_chat':
      return <ChatStepFields action={action} onChange={onChange} />
    case 'post_status_incident':
      return (
        <p className="text-[11px] text-muted-foreground">
          {intl.formatMessage({
            id: 'automation.builder.status.post.hint',
            defaultMessage:
              'Posts it now with no person, after the same checks as posting automatically. If a check fails, it tries again each minute.',
          })}
        </p>
      )
    case 'snooze_status_incident':
      return (
        <Field
          label={intl.formatMessage({
            id: 'automation.builder.status.snooze.for',
            defaultMessage: 'Snooze for (minutes)',
          })}
        >
          <ClampedIntInput
            value={action.minutes}
            min={5}
            max={MAX_STATUS_SNOOZE_MINUTES}
            onCommit={(minutes) => onChange({ ...action, minutes })}
            className="h-8 w-24 text-sm"
          />
        </Field>
      )
    case 'add_status_incident_update':
      return (
        <>
          <Field
            label={intl.formatMessage({
              id: 'automation.builder.status.update.status',
              defaultMessage: 'Status',
            })}
          >
            <Select
              value={action.status}
              onValueChange={(status) =>
                onChange({ ...action, status: status as (typeof INCIDENT_STATUSES)[number] })
              }
            >
              <SelectTrigger size="sm" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {INCIDENT_STATUSES.map((s) => (
                  <SelectItem key={s} value={s}>
                    {incidentStatusLabel(intl, s)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <Field
            label={intl.formatMessage({
              id: 'automation.builder.status.update.message',
              defaultMessage: 'Message',
            })}
          >
            <Textarea
              value={action.body}
              maxLength={MAX_STATUS_UPDATE_BODY_LENGTH}
              rows={4}
              onChange={(e) => onChange({ ...action, body: e.target.value })}
              className="text-sm"
            />
          </Field>
          <label className="flex items-center gap-2 text-xs">
            <input
              type="checkbox"
              checked={action.notifySubscribers}
              onChange={(e) => onChange({ ...action, notifySubscribers: e.target.checked })}
              className="size-3.5 accent-primary"
            />
            {intl.formatMessage({
              id: 'automation.builder.status.update.notify',
              defaultMessage: 'Email subscribers',
            })}
          </label>
        </>
      )
  }
}
