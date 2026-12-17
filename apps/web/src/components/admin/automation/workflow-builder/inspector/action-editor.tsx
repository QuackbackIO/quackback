/**
 * The action step editor, ported from the old popover version: each action
 * type's config UI (team/agent selects, tag picker, priority, snooze, SLA
 * policy, set attribute, ticket status and due date). Logic and config shapes are unchanged — only the
 * home (inspector panel instead of a popover) and the entity source (the
 * shared WorkflowEntitiesProvider instead of a canvas-local context) differ.
 */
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
import { AttributeValueInput } from '@/components/admin/conversation/attribute-value-input'
import { MAX_CONVERSATION_MESSAGE_LENGTH } from '@/lib/shared/conversation/types'
import { useWorkflowEntities } from '../entities'
import { Field, EntitySelect, DurationInput } from './shared'
import { StatusActionFields, actionLabel, isStatusAction } from './status-steps'
import {
  PRIORITIES,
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

type TicketDueAction = Extract<GraphAction, { type: 'set_ticket_due_date' }>
type TicketDueMode = 'relative' | 'datetime' | 'clear'

/** Default offset (1 day) when switching into relative mode — the same as
 *  defaultAction's for a fresh step (workflow-graph.ts). */
const DEFAULT_DUE_SECONDS = 86400

function ticketDueMode(action: TicketDueAction): TicketDueMode {
  if ('seconds' in action) return 'relative'
  return action.dueAtIso === null ? 'clear' : 'datetime'
}

/** set_ticket_due_date's config: a relative offset from when the step runs,
 *  a fixed date and time, or clearing the date. Its own component so the
 *  intl hook only runs where this action is being edited. */
function TicketDueDateFields({
  action,
  onChange,
}: {
  action: TicketDueAction
  onChange: (action: GraphAction) => void
}) {
  const intl = useIntl()
  const setMode = (mode: TicketDueMode) => {
    if (mode === 'clear') return onChange({ type: 'set_ticket_due_date', dueAtIso: null })
    if (mode === 'relative') {
      return onChange({ type: 'set_ticket_due_date', seconds: DEFAULT_DUE_SECONDS })
    }
    const d = new Date()
    d.setDate(d.getDate() + 1)
    d.setHours(17, 0, 0, 0)
    onChange({ type: 'set_ticket_due_date', dueAtIso: d.toISOString() })
  }

  return (
    <>
      <Field
        label={intl.formatMessage({
          id: 'admin.automation.action.setTicketDueDate.mode',
          defaultMessage: 'Due date',
        })}
      >
        <Select value={ticketDueMode(action)} onValueChange={(v) => setMode(v as TicketDueMode)}>
          <SelectTrigger size="sm" className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="relative">
              {intl.formatMessage({
                id: 'admin.automation.action.setTicketDueDate.modeRelative',
                defaultMessage: 'Relative to when this step runs',
              })}
            </SelectItem>
            <SelectItem value="datetime">
              {intl.formatMessage({
                id: 'admin.automation.action.setTicketDueDate.modeDate',
                defaultMessage: 'Specific date',
              })}
            </SelectItem>
            <SelectItem value="clear">
              {intl.formatMessage({
                id: 'admin.automation.action.setTicketDueDate.modeClear',
                defaultMessage: 'Clear the due date',
              })}
            </SelectItem>
          </SelectContent>
        </Select>
      </Field>
      {'seconds' in action && (
        <Field
          label={intl.formatMessage({
            id: 'admin.automation.action.setTicketDueDate.dueIn',
            defaultMessage: 'Due in',
          })}
        >
          <DurationInput
            seconds={action.seconds}
            onChange={(seconds) => onChange({ type: 'set_ticket_due_date', seconds })}
          />
        </Field>
      )}
      {!('seconds' in action) && action.dueAtIso !== null && (
        <DateTimePicker
          value={new Date(action.dueAtIso)}
          minDate={new Date()}
          onChange={(d) =>
            d && onChange({ type: 'set_ticket_due_date', dueAtIso: d.toISOString() })
          }
        />
      )}
      <p className="text-[11px] text-muted-foreground">
        {intl.formatMessage({
          id: 'admin.automation.action.setTicketDueDate.help',
          defaultMessage: 'Applies to the ticket linked to this conversation.',
        })}
      </p>
    </>
  )
}

export function ActionEditor({
  action,
  onChange,
  triggerType = '',
}: {
  action: GraphAction
  onChange: (action: GraphAction) => void
  /** Narrows the action list to the ones the workflow's trigger can run. */
  triggerType?: string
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

      {action.type === 'set_ticket_due_date' && (
        <TicketDueDateFields action={action} onChange={onChange} />
      )}

      {action.type === 'add_ticket_watcher' && (
        <Field label={t(A.teammate)}>
          <EntitySelect
            value={action.principalId}
            placeholder={t(A.chooseTeammate)}
            items={members}
            onChange={(principalId) => onChange({ ...action, principalId })}
          />
          <p className="mt-1 text-[11px] text-muted-foreground">{t(A.ticketWatcherHint)}</p>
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
