/** Action settings for the step inspector. Entity pickers share the builder's registry. */
import { useState } from 'react'
import { useIntl, type MessageDescriptor } from 'react-intl'
import { ACTION_EDITOR_MESSAGES as A } from './messages'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { CopyButton } from '@/components/shared/copy-button'
import { getWorkflowWebhookSecretFn } from '@/lib/server/functions/workflows'
import { Textarea } from '@/components/ui/textarea'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { DateTimePicker } from '@/components/ui/datetime-picker'
import { ticketOptionName } from '@/lib/shared/tickets'
import { DEFAULT_OFFICE_HOURS_SCHEDULE } from '@/lib/shared/office-hours'
import { canCopyField } from '@/lib/shared/workflows/fields'
import { DATE_MODES, DayCountInput } from '@/components/admin/conversation/date-rule-input'
import { editorMessages } from '../editor-messages'
import { AttributeValueInput } from '@/components/admin/conversation/attribute-value-input'
import { MAX_CONVERSATION_MESSAGE_LENGTH } from '@/lib/shared/conversation/types'
import { useWorkflowEntities } from '../entities'
import { Field, EntitySelect, DurationInput } from './shared'
import { workflowMessages as M } from '../../workflow-messages'
import { CheckList, toggled, StatusActionFields, actionLabel, isStatusAction } from './status-steps'
import {
  PRIORITIES,
  MAX_NOTIFICATION_LENGTH,
  PRIORITY_MESSAGES,
  attributeValueText,
  defaultAction,
  isNeedsSetupRef,
  parseAttributeValue,
  actionTypesForTrigger,
  type ActionType,
  type GraphAction,
} from '../../workflow-graph'

type SnoozeAction = Extract<GraphAction, { type: 'snooze' }>
type SnoozeMode = 'reply' | 'duration' | 'datetime'

/** Default duration (1 hour) when switching into relative mode — matches the
 *  wait step's own default (createStep's 'wait' case, workflow-graph.ts). */
const DEFAULT_SNOOZE_SECONDS = 3600

/** Sentinel for convert_to_ticket's unset type: the customer-category default
 *  (Radix Select items can't carry an empty value, so "clear" is an item). */
const CATEGORY_DEFAULT_TYPE = '__category_default__'

function snoozeMode(action: SnoozeAction): SnoozeMode {
  if ('seconds' in action) return 'duration'
  return action.untilIso === null ? 'reply' : 'datetime'
}

export function ActionEditor({
  action,
  onChange,
  triggerType = '',
  officeTimezone,
}: {
  action: GraphAction
  onChange: (action: GraphAction) => void
  /** Narrows the action list to the ones the workflow's trigger can run. */
  triggerType?: string
  officeTimezone?: string
}) {
  const intl = useIntl()
  const t = (message: MessageDescriptor) => intl.formatMessage(message)
  const actionTypes = actionTypesForTrigger(triggerType)
  const { members, teams, tags, slaPolicies, ticketStatuses, ticketTypes, attributes } =
    useWorkflowEntities()

  const setSnoozeMode = (mode: SnoozeMode) => {
    if (mode === 'reply') return onChange({ type: 'snooze', untilIso: null })
    if (mode === 'duration') return onChange({ type: 'snooze', seconds: DEFAULT_SNOOZE_SECONDS })
    const d = new Date()
    d.setDate(d.getDate() + 1)
    d.setHours(9, 0, 0, 0)
    onChange({ type: 'snooze', untilIso: d.toISOString() })
  }

  return (
    <div className="space-y-3">
      <Field label={t(A.action)}>
        <Select
          value={action.type}
          onValueChange={(v) => v !== action.type && onChange(defaultAction(v as ActionType))}
        >
          <SelectTrigger size="sm" className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {(actionTypes.includes(action.type) ? actionTypes : [action.type, ...actionTypes]).map(
              (t) => (
                <SelectItem key={t} value={t}>
                  {actionLabel(intl, t)}
                </SelectItem>
              )
            )}
          </SelectContent>
        </Select>
      </Field>

      {isStatusAction(action) && <StatusActionFields action={action} onChange={onChange} />}

      {action.type === 'notify_teammates' && (
        <>
          <CheckList
            items={[{ id: 'assignee', label: t(M.notifyAssignee) }]}
            selected={action.assignee ? ['assignee'] : []}
            onToggle={(_, assignee) => onChange({ ...action, assignee })}
          />
          <Field label={t(A.team)}>
            <EntitySelect
              value={action.teamId ?? 'none'}
              placeholder={t(A.chooseTeam)}
              items={[{ id: 'none', name: t(PRIORITY_MESSAGES.none) }, ...teams]}
              onChange={(teamId) =>
                onChange({ ...action, teamId: teamId === 'none' ? undefined : teamId })
              }
            />
          </Field>
          <Field
            label={t({
              id: 'automation.builder.status.notify.teammates',
              defaultMessage: 'Teammates',
            })}
          >
            <CheckList
              items={members.map(({ id, name }) => ({ id, label: name }))}
              selected={action.principalIds ?? []}
              onToggle={(id, checked) =>
                onChange({
                  ...action,
                  principalIds: toggled(action.principalIds ?? [], id, checked),
                })
              }
            />
          </Field>
          <Field
            label={t({ id: 'automation.builder.status.update.message', defaultMessage: 'Message' })}
          >
            <Textarea
              maxLength={MAX_NOTIFICATION_LENGTH}
              value={action.message}
              onChange={(e) => onChange({ ...action, message: e.target.value })}
            />
          </Field>
        </>
      )}
      {action.type === 'assign_agent' && (
        <Field label={t(A.teammate)}>
          <EntitySelect
            value={action.principalId}
            placeholder={t(A.chooseTeammate)}
            items={members}
            onChange={(principalId) => onChange({ ...action, principalId })}
          />
        </Field>
      )}

      {action.type === 'assign_team' && (
        <Field label={t(A.team)}>
          <EntitySelect
            value={action.teamId}
            placeholder={t(A.chooseTeam)}
            items={teams}
            onChange={(teamId) => onChange({ ...action, teamId })}
          />
        </Field>
      )}

      {(action.type === 'add_tag' || action.type === 'remove_tag') && (
        <Field label={t(A.tag)}>
          <EntitySelect
            value={action.tagId}
            placeholder={t(A.chooseTag)}
            items={tags}
            onChange={(tagId) => onChange({ ...action, tagId })}
          />
        </Field>
      )}

      {action.type === 'set_priority' && (
        <Field label={t(A.priority)}>
          <Select
            value={action.priority}
            onValueChange={(priority) =>
              onChange({ ...action, priority: priority as typeof action.priority })
            }
          >
            <SelectTrigger size="sm" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {PRIORITIES.map((p) => (
                <SelectItem key={p} value={p}>
                  {t(PRIORITY_MESSAGES[p])}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
      )}

      {action.type === 'snooze' && (
        <>
          <Field label={t(A.snooze)}>
            <Select
              value={snoozeMode(action)}
              onValueChange={(v) => setSnoozeMode(v as SnoozeMode)}
            >
              <SelectTrigger size="sm" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="reply">{t(A.untilReply)}</SelectItem>
                <SelectItem value="duration">{t(A.forDuration)}</SelectItem>
                <SelectItem value="datetime">{t(A.untilDate)}</SelectItem>
              </SelectContent>
            </Select>
          </Field>
          {'seconds' in action && (
            <Field label={t(A.duration)}>
              <DurationInput
                seconds={action.seconds}
                onChange={(seconds) => onChange({ type: 'snooze', seconds })}
              />
            </Field>
          )}
          {!('seconds' in action) && action.untilIso !== null && (
            <DateTimePicker
              value={new Date(action.untilIso)}
              minDate={new Date()}
              onChange={(d) => d && onChange({ type: 'snooze', untilIso: d.toISOString() })}
            />
          )}
        </>
      )}

      {action.type === 'apply_sla' && (
        <>
          <Field label={t(A.applyTo)}>
            {/* Ticket-anchored TTR (support platform §4.6): 'ticket' stamps
                the policy's time-to-resolve clock onto the conversation's
                linked customer ticket instead of the conversation clocks.
                Absent target = 'conversation' (pre-target graphs). */}
            <Select
              value={action.target ?? 'conversation'}
              onValueChange={(target) =>
                onChange({ ...action, target: target as 'conversation' | 'ticket' })
              }
            >
              <SelectTrigger size="sm" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="conversation">{t(A.conversation)}</SelectItem>
                <SelectItem value="ticket">{t(A.linkedTicket)}</SelectItem>
              </SelectContent>
            </Select>
            {(action.target ?? 'conversation') === 'ticket' && (
              <p className="mt-1 text-[11px] text-muted-foreground">{t(A.linkedTicketHint)}</p>
            )}
          </Field>
          <Field label={t(A.slaPolicy)}>
            {/* Template needs-setup placeholders read as unset (show the
              placeholder text), unlike a real-but-unresolved stored id. */}
            <Select
              value={isNeedsSetupRef(action.policyId) ? undefined : action.policyId || undefined}
              onValueChange={(policyId) => onChange({ ...action, policyId })}
            >
              <SelectTrigger size="sm" className="w-full">
                <SelectValue placeholder={t(A.chooseSla)} />
              </SelectTrigger>
              <SelectContent>
                {slaPolicies.map((p) => (
                  <SelectItem key={p.id} value={p.id}>
                    <span className="flex flex-col items-start">
                      <span>
                        {p.name}
                        {/* Target=ticket only reads the resolve clock — say so on
                            policies that don't set one (they no-op there). */}
                        {(action.target ?? 'conversation') === 'ticket' &&
                          !p.hasTimeToResolveTarget && (
                            <span className="text-muted-foreground"> {t(A.noResolveTarget)}</span>
                          )}
                      </span>
                      <span className="text-xs text-muted-foreground">{p.targetsSummary}</span>
                    </span>
                  </SelectItem>
                ))}
                {/* A stored id that no longer resolves (archived / imported JSON)
                  stays selectable so the step doesn't render blank. */}
                {action.policyId &&
                  !isNeedsSetupRef(action.policyId) &&
                  !slaPolicies.some((p) => p.id === action.policyId) && (
                    <SelectItem value={action.policyId}>
                      <span className="font-mono text-xs">{action.policyId}</span>
                    </SelectItem>
                  )}
              </SelectContent>
            </Select>
          </Field>
        </>
      )}

      {action.type === 'set_field' && (
        <SetFieldEditor action={action} onChange={onChange} officeTimezone={officeTimezone} />
      )}

      {action.type === 'set_attribute' && (
        <>
          <Field label={t(A.attribute)}>
            <EntitySelect
              value={action.key}
              placeholder={t(A.chooseAttribute)}
              items={attributes.map((d) => ({ id: d.key, name: d.label }))}
              // Reset the value on a definition switch: types differ.
              onChange={(key) => onChange({ ...action, key, value: null })}
            />
          </Field>
          {(() => {
            const def = attributes.find((d) => d.key === action.key)
            if (def) {
              return (
                <Field label={t(A.value)}>
                  <AttributeValueInput
                    definition={def}
                    value={action.value}
                    onChange={(value) => onChange({ ...action, value })}
                    className="w-full"
                  />
                </Field>
              )
            }
            // A stored graph can reference a key with no live definition
            // (archived, or authored before the registry): keep the raw
            // JSON-typed input so the node stays editable.
            if (action.key) {
              return (
                <Field label={t(A.value)}>
                  <Input
                    value={attributeValueText(action.value)}
                    onChange={(e) =>
                      onChange({ ...action, value: parseAttributeValue(e.target.value) })
                    }
                    placeholder="vip"
                    className="h-8 text-sm"
                  />
                </Field>
              )
            }
            return null
          })()}
        </>
      )}

      {action.type === 'add_note' && (
        <Field label={t(A.note)}>
          <Textarea
            value={action.body}
            onChange={(e) => onChange({ ...action, body: e.target.value })}
            maxLength={MAX_CONVERSATION_MESSAGE_LENGTH}
            placeholder={t(A.notePlaceholder)}
            className="min-h-20 text-sm"
          />
          <p className="text-[11px] text-muted-foreground">{t(A.noteHint)}</p>
        </Field>
      )}

      {action.type === 'close' && <p className="text-xs text-muted-foreground">{t(A.closeHint)}</p>}

      {action.type === 'reopen' && (
        <p className="text-xs text-muted-foreground">{t(A.reopenHint)}</p>
      )}

      {action.type === 'set_ticket_status' && (
        <Field label={t(A.ticketStatus)}>
          <EntitySelect
            value={action.statusId}
            placeholder={t(A.chooseTicketStatus)}
            items={ticketStatuses}
            onChange={(statusId) => onChange({ ...action, statusId })}
          />
          <p className="mt-1 text-[11px] text-muted-foreground">{t(A.ticketStatusHint)}</p>
        </Field>
      )}

      {action.type === 'convert_to_ticket' && (
        <Field label={t(A.ticketType)}>
          <EntitySelect
            value={action.ticketTypeId ?? CATEGORY_DEFAULT_TYPE}
            placeholder={t(A.categoryDefault)}
            items={[{ id: CATEGORY_DEFAULT_TYPE, name: t(A.categoryDefault) }, ...ticketTypes]}
            onChange={(ticketTypeId) =>
              onChange({
                ...action,
                ticketTypeId: ticketTypeId === CATEGORY_DEFAULT_TYPE ? undefined : ticketTypeId,
              })
            }
          />
          <p className="mt-1 text-[11px] text-muted-foreground">{t(A.convertHint)}</p>
        </Field>
      )}

      {action.type === 'send_webhook' && (
        <Field label={t(A.webhookUrl)}>
          <Input
            type="url"
            inputMode="url"
            value={action.url}
            onChange={(e) => onChange({ ...action, url: e.target.value })}
            placeholder="https://example.com/hooks/quackback"
          />
          <p className="mt-1 text-[11px] text-muted-foreground">{t(A.webhookHint)}</p>
        </Field>
      )}

      {action.type === 'send_webhook' && <WebhookSigningSecret url={action.url} />}
    </div>
  )
}

/**
 * The secret this step signs its deliveries with, shown on request so the
 * receiver can verify them. It belongs to the URL, so it is hidden again
 * whenever the URL changes.
 */
export function WebhookSigningSecret({ url }: { url: string }) {
  const [shown, setShown] = useState<{ url: string; secret: string } | null>(null)
  const [loading, setLoading] = useState(false)
  const [failed, setFailed] = useState(false)
  const secret = shown?.url === url ? shown.secret : null
  const intl = useIntl()

  const reveal = async () => {
    setLoading(true)
    setFailed(false)
    try {
      const result = await getWorkflowWebhookSecretFn({ data: { url } })
      setShown({ url, secret: result.secret })
    } catch {
      setFailed(true)
    } finally {
      setLoading(false)
    }
  }

  return (
    <Field label={intl.formatMessage(A.signingSecret)}>
      {secret ? (
        <div className="flex items-center gap-2">
          <Input
            readOnly
            value={secret}
            className="font-mono text-xs"
            aria-label={intl.formatMessage(A.signingSecret)}
          />
          <CopyButton value={secret} aria-label={intl.formatMessage(A.copySecret)} />
        </div>
      ) : (
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={reveal}
          disabled={loading || !url.startsWith('https://')}
        >
          {intl.formatMessage(A.showSecret)}
        </Button>
      )}
      <p className="mt-1 text-[11px] text-muted-foreground">
        {intl.formatMessage(failed ? A.secretFailed : A.secretHint)}
      </p>
    </Field>
  )
}

type SetField = Extract<GraphAction, { type: 'set_field' }>

function SetFieldEditor({
  action,
  onChange,
  officeTimezone,
}: {
  action: SetField
  onChange: (action: SetField) => void
  officeTimezone?: string
}) {
  const intl = useIntl()
  const t = (message: MessageDescriptor) => intl.formatMessage(message)
  const { ticketFields } = useWorkflowEntities()
  const target = ticketFields.find((f) => f.id === action.field)
  const sources = target ? ticketFields.filter((f) => canCopyField(f, target)) : []
  const { value } = action
  const change = (value: SetField['value']) => onChange({ ...action, value })
  const fixed = (id: string) => ({
    kind: 'fixed' as const,
    value: ticketFields.find((f) => f.id === id)?.fieldType === 'checkbox' ? false : '',
  })
  const choose = t(editorMessages.chooseField)
  return (
    <>
      <Field label={t(A.field)}>
        <EntitySelect
          items={ticketFields}
          value={action.field}
          placeholder={choose}
          onChange={(field) => onChange({ ...action, field, value: fixed(field) })}
        />
      </Field>
      {target && (
        <Field label={t(A.value)}>
          <div className="flex items-center gap-1.5">
            {value.kind === 'days' && (
              <DayCountInput
                min={0}
                value={Number.isFinite(value.days) ? value.days : ''}
                onChange={(days) => change({ kind: 'days', days: days === '' ? NaN : days })}
              />
            )}
            <Select
              value={value.kind}
              onValueChange={(kind) => {
                switch (kind) {
                  case 'fixed':
                    return change(fixed(action.field))
                  case 'days':
                    return change({ kind, days: 1 })
                  case 'copy':
                    return change({ kind, field: '' })
                  case 'clear':
                    return change({ kind })
                }
              }}
            >
              <SelectTrigger size="sm" aria-label={t(A.value)} className="min-w-0 flex-1">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="fixed">{t(A.fixed)}</SelectItem>
                {(target.fieldType === 'date' || target.fieldType === 'date_time') && (
                  <SelectItem value="days">{t(DATE_MODES.future)}</SelectItem>
                )}
                {(sources.length > 0 || value.kind === 'copy') && (
                  <SelectItem value="copy">{t(A.copy)}</SelectItem>
                )}
                {!target.form?.required && <SelectItem value="clear">{t(A.clear)}</SelectItem>}
              </SelectContent>
            </Select>
          </div>
          {value.kind === 'days' && target.fieldType === 'date_time' && (
            <span className="text-xs text-muted-foreground">
              09:00 · {officeTimezone ?? DEFAULT_OFFICE_HOURS_SCHEDULE.timezone}
            </span>
          )}
          {value.kind === 'fixed' && (
            <AttributeValueInput
              definition={target}
              value={
                target.form && typeof value.value === 'string'
                  ? ticketOptionName(target.form, value.value)
                  : value.value
              }
              onChange={(next) => change({ kind: 'fixed', value: next ?? '' })}
              className="w-full"
            />
          )}
          {value.kind === 'copy' && (
            <EntitySelect
              items={sources}
              value={value.field}
              placeholder={choose}
              onChange={(field) => change({ kind: 'copy', field })}
            />
          )}
        </Field>
      )}
    </>
  )
}
