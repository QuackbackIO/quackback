/**
 * The action step editor, ported from the old popover version: each action
 * type's config UI (team/agent selects, tag picker, priority, snooze, SLA
 * policy, set attribute, ticket status and due date). Logic and config shapes are unchanged — only the
 * home (inspector panel instead of a popover) and the entity source (the
 * shared WorkflowEntitiesProvider instead of a canvas-local context) differ.
 */
import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { useIntl } from 'react-intl'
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
  PRIORITY_LABELS,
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
      <Field label="Action">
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
        <Field label="Teammate">
          <EntitySelect
            value={action.principalId}
            placeholder="Choose teammate"
            items={members}
            onChange={(principalId) => onChange({ ...action, principalId })}
          />
        </Field>
      )}

      {action.type === 'assign_team' && (
        <Field label="Team">
          <EntitySelect
            value={action.teamId}
            placeholder="Choose team"
            items={teams}
            onChange={(teamId) => onChange({ ...action, teamId })}
          />
        </Field>
      )}

      {(action.type === 'add_tag' || action.type === 'remove_tag') && (
        <Field label="Tag">
          <EntitySelect
            value={action.tagId}
            placeholder="Choose tag"
            items={tags}
            onChange={(tagId) => onChange({ ...action, tagId })}
          />
        </Field>
      )}

      {action.type === 'set_priority' && (
        <Field label="Priority">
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
                  {PRIORITY_LABELS[p]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
      )}

      {action.type === 'snooze' && (
        <>
          <Field label="Snooze">
            <Select
              value={snoozeMode(action)}
              onValueChange={(v) => setSnoozeMode(v as SnoozeMode)}
            >
              <SelectTrigger size="sm" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="reply">Until they reply</SelectItem>
                <SelectItem value="duration">For a duration</SelectItem>
                <SelectItem value="datetime">Until a date &amp; time</SelectItem>
              </SelectContent>
            </Select>
          </Field>
          {'seconds' in action && (
            <Field label="Duration">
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
          <Field label="Apply to">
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
                <SelectItem value="conversation">Conversation</SelectItem>
                <SelectItem value="ticket">Linked ticket (time to resolve)</SelectItem>
              </SelectContent>
            </Select>
            {(action.target ?? 'conversation') === 'ticket' && (
              <p className="mt-1 text-[11px] text-muted-foreground">
                Applies to the conversation&apos;s linked customer ticket. No linked ticket, or a
                policy with no time-to-resolve target, does nothing.
              </p>
            )}
          </Field>
          <Field label="SLA policy">
            {/* Template needs-setup placeholders read as unset (show the
              placeholder text), unlike a real-but-unresolved stored id. */}
            <Select
              value={isNeedsSetupRef(action.policyId) ? undefined : action.policyId || undefined}
              onValueChange={(policyId) => onChange({ ...action, policyId })}
            >
              <SelectTrigger size="sm" className="w-full">
                <SelectValue placeholder="Choose SLA policy" />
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
                            <span className="text-muted-foreground"> (no resolve target)</span>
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
          <Field label="Attribute">
            <EntitySelect
              value={action.key}
              placeholder="Choose attribute"
              items={attributes.map((d) => ({ id: d.key, name: d.label }))}
              // Reset the value on a definition switch: types differ.
              onChange={(key) => onChange({ ...action, key, value: null })}
            />
          </Field>
          {(() => {
            const def = attributes.find((d) => d.key === action.key)
            if (def) {
              return (
                <Field label="Value">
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
                <Field label="Value">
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
        <Field label="Note">
          <Textarea
            value={action.body}
            onChange={(e) => onChange({ ...action, body: e.target.value })}
            maxLength={MAX_CONVERSATION_MESSAGE_LENGTH}
            placeholder="e.g. Escalated per the customer's VIP tier, routing to the billing team."
            className="min-h-20 text-sm"
          />
          <p className="text-[11px] text-muted-foreground">
            Posted as an internal note, visible to teammates only, never to the customer. Plain text
            for now.
          </p>
        </Field>
      )}

      {action.type === 'close' && (
        <p className="text-xs text-muted-foreground">
          Closes the conversation and ends the run for this path.
        </p>
      )}

      {action.type === 'reopen' && (
        <p className="text-xs text-muted-foreground">
          Reopens a closed conversation, moving it back into an active queue.
        </p>
      )}

      {action.type === 'set_ticket_status' && (
        <Field label="Ticket status">
          <EntitySelect
            value={action.statusId}
            placeholder="Choose ticket status"
            items={ticketStatuses}
            onChange={(statusId) => onChange({ ...action, statusId })}
          />
          <p className="mt-1 text-[11px] text-muted-foreground">
            Applies to the conversation&apos;s linked customer ticket. No linked ticket fails this
            step.
          </p>
        </Field>
      )}

      {action.type === 'set_ticket_due_date' && (
        <TicketDueDateFields action={action} onChange={onChange} />
      )}

      {action.type === 'add_ticket_watcher' && (
        <Field label="Teammate">
          <EntitySelect
            value={action.principalId}
            placeholder="Choose teammate"
            items={members}
            onChange={(principalId) => onChange({ ...action, principalId })}
          />
          <p className="mt-1 text-[11px] text-muted-foreground">
            Adds them as a watcher of the conversation&apos;s linked customer ticket. No linked
            ticket, or a teammate who can&apos;t see it, fails this step.
          </p>
        </Field>
      )}

      {action.type === 'convert_to_ticket' && (
        <Field label="Ticket type">
          <EntitySelect
            value={action.ticketTypeId ?? CATEGORY_DEFAULT_TYPE}
            placeholder="Category default"
            items={[{ id: CATEGORY_DEFAULT_TYPE, name: 'Category default' }, ...ticketTypes]}
            onChange={(ticketTypeId) =>
              onChange({
                ...action,
                ticketTypeId: ticketTypeId === CATEGORY_DEFAULT_TYPE ? undefined : ticketTypeId,
              })
            }
          />
          <p className="mt-1 text-[11px] text-muted-foreground">
            Creates a customer ticket from this conversation and links it. Already linked to a
            ticket? Does nothing. &quot;Category default&quot; files the customer-category default
            type.
          </p>
        </Field>
      )}

      {action.type === 'send_webhook' && (
        <Field label="Webhook URL">
          <Input
            type="url"
            inputMode="url"
            value={action.url}
            onChange={(e) => onChange({ ...action, url: e.target.value })}
            placeholder="https://example.com/hooks/quackback"
          />
          <p className="mt-1 text-[11px] text-muted-foreground">
            Sends an idempotent POST with the workflow run and conversation context.
          </p>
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
    <Field label="Signing secret">
      {secret ? (
        <div className="flex items-center gap-2">
          <Input
            readOnly
            value={secret}
            className="font-mono text-xs"
            aria-label="Signing secret"
          />
          <CopyButton value={secret} aria-label="Copy signing secret" />
        </div>
      ) : (
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={reveal}
          disabled={loading || !url.startsWith('https://')}
        >
          Show secret
        </Button>
      )}
      <p className="mt-1 text-[11px] text-muted-foreground">
        {failed
          ? 'Could not load the secret. Check the URL and try again.'
          : 'Verify the X-Quackback-Signature header with it, as for outgoing webhooks.'}
      </p>
    </Field>
  )
}
