/**
 * The trigger step editor: which event starts the workflow, which channels
 * it fires for, and the workflow's class (customer-facing/exclusive vs.
 * background/parallel — support platform §4.6's dispatcher split).
 */
import { CheckIcon, ChevronDownIcon, AdjustmentsHorizontalIcon } from '@heroicons/react/24/outline'
import { DayCountInput } from '@/components/admin/conversation/date-rule-input'
import { MAX_DATE_OFFSET } from '@/lib/shared/conversation/date-rules'
import { DEFAULT_OFFICE_HOURS_SCHEDULE } from '@/lib/shared/office-hours'
import { useId, useState } from 'react'
import { useIntl, type MessageDescriptor } from 'react-intl'
import { isStatusTriggerType } from '@/lib/shared/workflow-trigger-types'
import { StatusTriggerFields, statusTriggerLabel } from './status-steps'
import { cn } from '@/lib/shared/utils'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import type { TriggerSettingsDraft } from '../use-workflow-builder'
import { ClampedIntInput, EntitySelect, Field, MinutesField, setDroppableSetting } from './shared'
import { RuleGroupBuilder } from './rule-group-builder'
import { editorMessages as M } from '../editor-messages'
import { CARD_MESSAGES } from '../step-content'
import { Input } from '@/components/ui/input'
import { useEntityLabels, useWorkflowEntities } from '../entities'
import { conditionSummary, AUTHORABLE_TRIGGER_MESSAGES } from '../../workflow-graph'
import { ACTION_EDITOR_MESSAGES as A, TRIGGER_EDITOR_MESSAGES as T } from './messages'
import {
  DATE_TIMING,
  dateTiming,
  isTimedField,
  DEFAULT_BREACH_LEAD_MINUTES,
  DEFAULT_INACTIVITY_MINUTES,
  CONDITION_OPTION_MESSAGES,
  FREQUENCY_CAP_MESSAGES,
  FREQUENCY_CAP_TYPES,
  MAX_BREACH_LEAD_MINUTES,
  MAX_FREQUENCY_CAP_COUNT,
  MAX_FREQUENCY_CAP_DAYS,
  MAX_INACTIVITY_MINUTES,
  SEND_WINDOW_MESSAGES,
  SEND_WINDOW_TYPES,
  STATUS_TRIGGER_TYPES,
  TICKET_STATUS_CATEGORY_MESSAGES,
  TICKET_STATUS_CATEGORY_TYPES,
  TRIGGER_CHANNELS,
  TRIGGER_DESCRIPTION_MESSAGES,
  TRIGGER_MESSAGES,
  TRIGGER_TYPES,
  UNRESPONSIVE_TRIGGER_TYPES,
  WORKFLOW_CLASSES,
  WORKFLOW_CLASS_MESSAGES,
  audienceUnreachableFieldWarning,
  defaultFrequencyCap,
  type FrequencyCap,
  type FrequencyCapType,
  type GraphCondition,
  type SendWindow,
  type WorkflowClassValue,
} from '../../workflow-graph'

/** The trigger's Audience section has no JSON-mode escape hatch of its own
 *  (unlike the condition step / branch paths, which sit inside the graph's
 *  "Edit as JSON" toggle) — a too-deep stored audience still renders (as a
 *  read-only notice, never blocking) but points at removing/replacing it
 *  here rather than "use JSON mode", which doesn't exist for trigger
 *  settings. */
export function TriggerEditor({
  officeTimezone,
  triggerType,
  onChangeTriggerType,
  triggerSettings,
  onChangeTriggerSettings,
  workflowClass,
  onChangeClass,
}: {
  officeTimezone?: string
  triggerType: string
  onChangeTriggerType: (v: string) => void
  triggerSettings: TriggerSettingsDraft
  onChangeTriggerSettings: (v: TriggerSettingsDraft) => void
  workflowClass: WorkflowClassValue
  onChangeClass: (v: WorkflowClassValue) => void
}) {
  const intl = useIntl()
  const labels = useEntityLabels()
  const { ticketFields } = useWorkflowEntities()
  const [emptyDays, setEmptyDays] = useState(false)
  const offset = typeof triggerSettings.dateDays === 'number' ? triggerSettings.dateDays : 0
  const timed = isTimedField(ticketFields, triggerSettings.dateField)
  const setOffset = (dateDays: number) => {
    setEmptyDays(false)
    onChangeTriggerSettings({ ...triggerSettings, dateDays })
  }
  const t = (message: MessageDescriptor) => intl.formatMessage(message)
  const isStatusTrigger = isStatusTriggerType(triggerType)
  // A status workflow runs in the background: nothing to hold exclusively.
  const changeTriggerType = (next: string) => {
    onChangeTriggerType(next)
    // The draft reducer keeps status workflows in the background.
  }
  const toggleChannel = (value: string, checked: boolean) => {
    const channels = checked
      ? [...triggerSettings.channels, value]
      : triggerSettings.channels.filter((c) => c !== value)
    onChangeTriggerSettings({ ...triggerSettings, channels })
  }

  // 'unlimited' is never written back: an absent key and a stored
  // { type: 'unlimited' } read identically to the guard (frequencyCapAllows),
  // so switching back to "No limit" just drops the key instead of storing a
  // no-op value.
  const frequencyCap = (triggerSettings.frequencyCap as FrequencyCap | undefined) ?? {
    type: 'unlimited',
  }

  const setFrequencyCapType = (type: FrequencyCapType) =>
    setDroppableSetting(
      triggerSettings,
      onChangeTriggerSettings,
      'frequencyCap',
      type === 'unlimited' ? undefined : defaultFrequencyCap(type),
      type === 'unlimited'
    )

  const setFrequencyCapDays = (days: number) =>
    onChangeTriggerSettings({
      ...triggerSettings,
      frequencyCap: { type: 'once_per_days', days },
    })

  const setFrequencyCapCount = (count: number) =>
    onChangeTriggerSettings({ ...triggerSettings, frequencyCap: { type: 'n_total', count } })

  // 'any' is never written back either, same "absence reads identically to
  // the no-op value" convention frequencyCap's 'unlimited' uses above.
  const sendWindow = (triggerSettings.sendWindow as SendWindow | undefined) ?? 'any'
  const setSendWindow = (next: SendWindow) =>
    setDroppableSetting(
      triggerSettings,
      onChangeTriggerSettings,
      'sendWindow',
      next,
      next === 'any'
    )

  const audience = (triggerSettings.audience as GraphCondition | undefined) ?? {}
  const setAudience = (next: GraphCondition) =>
    // {} ("matches everything") is the same as no audience configured at
    // all — drop the key instead of storing a no-op condition, mirroring
    // frequencyCap's 'unlimited'/sendWindow's 'any' convention above.
    setDroppableSetting(
      triggerSettings,
      onChangeTriggerSettings,
      'audience',
      next,
      Object.keys(next).length === 0
    )
  const audienceWarning = audienceUnreachableFieldWarning(intl, triggerType, audience)

  // The timer-driven triggers' own per-workflow threshold (support platform
  // §4.6): workflow-sweep.ts / sla.service.ts read these straight off the
  // stored triggerSettings, not from a condition, so — unlike frequencyCap/
  // sendWindow/audience above — there's no "unconfigured" sentinel to drop
  // back to; an absent key just reads as the same default the sweep falls
  // back to (see workflow.schemas.ts's DEFAULT_INACTIVITY_MINUTES /
  // DEFAULT_BREACH_LEAD_MINUTES), so this always writes a concrete value.
  const isUnresponsiveTrigger = (UNRESPONSIVE_TRIGGER_TYPES as readonly string[]).includes(
    triggerType
  )
  const isApproachingBreachTrigger = triggerType === 'sla.approaching_breach'
  const inactivityMinutes =
    (triggerSettings.inactivityMinutes as number | undefined) ?? DEFAULT_INACTIVITY_MINUTES
  const setInactivityMinutes = (value: number) =>
    onChangeTriggerSettings({ ...triggerSettings, inactivityMinutes: value })
  const breachLeadMinutes =
    (triggerSettings.breachLeadMinutes as number | undefined) ?? DEFAULT_BREACH_LEAD_MINUTES
  const setBreachLeadMinutes = (value: number) =>
    onChangeTriggerSettings({ ...triggerSettings, breachLeadMinutes: value })

  // ticket.status_changed's own optional filter (ticket triggers extension):
  // "any" is never written back either, same absence-reads-as-no-op
  // convention frequencyCap/sendWindow use above.
  const isTicketStatusChangedTrigger = triggerType === 'ticket.status_changed'
  const ticketStatusCategory = (triggerSettings.ticketStatusCategory as string | undefined) ?? 'any'
  const setTicketStatusCategory = (next: string) =>
    setDroppableSetting(
      triggerSettings,
      onChangeTriggerSettings,
      'ticketStatusCategory',
      next,
      next === 'any'
    )

  const triggerHint = TRIGGER_DESCRIPTION_MESSAGES[triggerType as (typeof TRIGGER_TYPES)[number]]
  const continueOnFailure = triggerSettings.onActionFailure === 'continue'
  const failureHint = useId()
  const failureSetting = (
    <Field label={t(T.onActionFailure)}>
      <Select
        value={continueOnFailure ? 'continue' : 'stop'}
        onValueChange={(value) =>
          setDroppableSetting(
            triggerSettings,
            onChangeTriggerSettings,
            'onActionFailure',
            value,
            value === 'stop'
          )
        }
      >
        <SelectTrigger
          size="sm"
          className="w-full"
          aria-label={t(T.onActionFailure)}
          aria-describedby={continueOnFailure ? failureHint : undefined}
        >
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="stop">{t(T.stopOnFailure)}</SelectItem>
          <SelectItem value="continue">{t(T.continueOnFailure)}</SelectItem>
        </SelectContent>
      </Select>
      {continueOnFailure && (
        <p id={failureHint} className="mt-1 text-[11px] text-muted-foreground">
          {t(T.uncertainOutcome)}
        </p>
      )}
    </Field>
  )

  return (
    <div className="space-y-4">
      <Field label={t(M.when)}>
        <Select value={triggerType} onValueChange={changeTriggerType}>
          <SelectTrigger aria-label={t(M.when)} className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectGroup>
              <SelectLabel>
                {intl.formatMessage({
                  id: 'automation.builder.triggerGroup.conversations',
                  defaultMessage: 'Conversations',
                })}
              </SelectLabel>
              {TRIGGER_TYPES.map((t) => (
                <SelectItem key={t} value={t}>
                  {intl.formatMessage(TRIGGER_MESSAGES[t])}
                </SelectItem>
              ))}
              <SelectItem value="date.reached">
                {t(AUTHORABLE_TRIGGER_MESSAGES['date.reached'])}
              </SelectItem>
              <SelectItem value="page.visited">
                {t(AUTHORABLE_TRIGGER_MESSAGES['page.visited'])}
              </SelectItem>
            </SelectGroup>
            <SelectGroup>
              <SelectLabel>
                {intl.formatMessage({
                  id: 'automation.builder.triggerGroup.status',
                  defaultMessage: 'Status page',
                })}
              </SelectLabel>
              {STATUS_TRIGGER_TYPES.map((t) => (
                <SelectItem key={t} value={t}>
                  {statusTriggerLabel(intl, t)}
                </SelectItem>
              ))}
            </SelectGroup>
          </SelectContent>
        </Select>
        {triggerHint && (
          <p className="mt-1 text-[11px] text-muted-foreground">
            {intl.formatMessage(triggerHint, { field: 'conversation.attr.<key>' })}
          </p>
        )}
      </Field>

      {isStatusTrigger && (
        <StatusTriggerFields
          triggerType={triggerType}
          triggerSettings={triggerSettings}
          onChangeTriggerSettings={onChangeTriggerSettings}
        />
      )}

      {isStatusTrigger ? failureSetting : renderConversationFields()}
    </div>
  )

  function renderConversationFields() {
    return (
      <>
        {isUnresponsiveTrigger && (
          <MinutesField
            label={t(T.silenceThreshold)}
            prefix={t(T.after)}
            suffix={t(T.minutesOfSilence)}
            value={inactivityMinutes}
            max={MAX_INACTIVITY_MINUTES}
            onCommit={setInactivityMinutes}
          />
        )}

        {isApproachingBreachTrigger && (
          <>
            <MinutesField
              label={t(T.leadTime)}
              prefix={t(T.warn)}
              suffix={t(T.minutesBeforeDeadline)}
              value={breachLeadMinutes}
              max={MAX_BREACH_LEAD_MINUTES}
              onCommit={setBreachLeadMinutes}
            />
            <p className="text-[11px] text-muted-foreground">{t(T.leadTimeHint)}</p>
          </>
        )}

        {triggerType === 'date.reached' && (
          <>
            <Field label={t(A.field)}>
              <EntitySelect
                items={ticketFields.filter(
                  (field) => field.fieldType === 'date' || field.fieldType === 'date_time'
                )}
                value={
                  typeof triggerSettings.dateField === 'string' ? triggerSettings.dateField : ''
                }
                placeholder={t(M.chooseField)}
                onChange={(dateField) => onChangeTriggerSettings({ ...triggerSettings, dateField })}
              />
            </Field>
            <Field label={t({ id: 'automation.builder.start', defaultMessage: 'Start' })}>
              <div className="flex items-center gap-1.5" onBlur={() => setEmptyDays(false)}>
                {offset !== 0 && (
                  <>
                    <DayCountInput
                      value={emptyDays ? '' : Math.abs(offset)}
                      onChange={(days) => {
                        if (days === '') return setEmptyDays(true)
                        setOffset(
                          Math.sign(offset) *
                            Math.min(MAX_DATE_OFFSET, Math.max(1, Math.round(days)))
                        )
                      }}
                    />
                    <span className="text-xs">
                      {new Intl.NumberFormat(intl.locale, {
                        style: 'unit',
                        unit: 'day',
                        unitDisplay: 'long',
                      })
                        .formatToParts(Math.abs(offset))
                        .find((part) => part.type === 'unit')?.value ?? t(T.days)}
                    </span>
                  </>
                )}
                <Select
                  value={dateTiming(offset)}
                  onValueChange={(value) =>
                    setOffset(
                      value === 'on' ? 0 : (value === 'before' ? -1 : 1) * (Math.abs(offset) || 1)
                    )
                  }
                >
                  <SelectTrigger size="sm" className="flex-1">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="before">{t(DATE_TIMING.before)}</SelectItem>
                    <SelectItem value="on">{t(timed ? DATE_TIMING.at : DATE_TIMING.on)}</SelectItem>
                    <SelectItem value="after">{t(DATE_TIMING.after)}</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              {(!timed || offset !== 0) && (
                <span className="text-xs text-muted-foreground">
                  {!timed && '09:00 · '}
                  {officeTimezone ?? DEFAULT_OFFICE_HOURS_SCHEDULE.timezone}
                </span>
              )}
            </Field>
          </>
        )}

        {triggerType === 'ticket.updated' && (
          <Field label={t(T.onlyRunFor)}>
            <Select
              value={
                typeof triggerSettings.ticketField === 'string'
                  ? triggerSettings.ticketField
                  : 'any'
              }
              onValueChange={(next) =>
                setDroppableSetting(
                  triggerSettings,
                  onChangeTriggerSettings,
                  'ticketField',
                  next,
                  next === 'any'
                )
              }
            >
              <SelectTrigger size="sm" className="w-full" aria-label={t(T.onlyRunFor)}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="any">{t(T.anyField)}</SelectItem>
                {ticketFields.map((field) => (
                  <SelectItem key={field.id} value={field.id}>
                    {field.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
        )}

        {isTicketStatusChangedTrigger && (
          <Field label={t(T.statusFilter)}>
            <Select value={ticketStatusCategory} onValueChange={setTicketStatusCategory}>
              <SelectTrigger size="sm" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="any">{t(T.anyStatusChange)}</SelectItem>
                {TICKET_STATUS_CATEGORY_TYPES.map((c) => (
                  <SelectItem key={c} value={c}>
                    {t(TICKET_STATUS_CATEGORY_MESSAGES[c])}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <p className="mt-1 text-[11px] text-muted-foreground">{t(T.statusFilterHint)}</p>
          </Field>
        )}

        {triggerType === 'page.visited' && (
          <Field label={t(T.onlyRunFor)}>
            <Input
              aria-label={t(T.onlyRunFor)}
              placeholder="/docs/*"
              maxLength={500}
              value={typeof triggerSettings.pagePath === 'string' ? triggerSettings.pagePath : ''}
              onChange={(e) =>
                setDroppableSetting(
                  triggerSettings,
                  onChangeTriggerSettings,
                  'pagePath',
                  e.target.value,
                  !e.target.value
                )
              }
            />
          </Field>
        )}
        <div className="border-t pt-4 text-xs text-muted-foreground">{t(M.only)}</div>
        <Field label={t(M.ch)}>
          <details className="wf-disclosure">
            <summary>
              <span>
                {triggerSettings.channels
                  .map((value) => {
                    const option = CONDITION_OPTION_MESSAGES[`conversation.channel:${value}`]
                    return option
                      ? t(option)
                      : (TRIGGER_CHANNELS.find((c) => c.value === value)?.label ?? value)
                  })
                  .join(', ') || t(CARD_MESSAGES.allChannels)}
              </span>
              <ChevronDownIcon className="size-4" />
            </summary>
            <div className="mt-2 space-y-1.5">
              {TRIGGER_CHANNELS.map((channel) => {
                const checked = triggerSettings.channels.includes(channel.value)
                return (
                  <label
                    key={channel.value}
                    className={cn(
                      'flex cursor-pointer items-center gap-2 rounded-md border px-2.5 py-1.5 text-xs',
                      checked ? 'border-primary bg-primary/5' : 'hover:bg-muted/40'
                    )}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={(e) => toggleChannel(channel.value, e.target.checked)}
                      className="size-3.5 accent-primary"
                    />
                    {CONDITION_OPTION_MESSAGES[`conversation.channel:${channel.value}`]
                      ? t(CONDITION_OPTION_MESSAGES[`conversation.channel:${channel.value}`]!)
                      : channel.label}
                  </label>
                )
              })}
            </div>
            <p className="mt-1 text-[11px] text-muted-foreground">{t(T.channelsHint)}</p>
          </details>
        </Field>

        <Field label={t(T.audience)}>
          <details className="wf-disclosure" open={!!triggerSettings.audience}>
            <summary>
              <span>
                {triggerSettings.audience
                  ? conditionSummary(
                      intl,
                      audience,
                      labels.attributes,
                      labels.teams,
                      labels.personAttributes,
                      labels.companyAttributes,
                      labels.ticketTypes
                    )
                  : t(M.everyone)}
              </span>
              <ChevronDownIcon className="size-4" />
            </summary>
            <div className="mt-3">
              <RuleGroupBuilder
                triggerType={triggerType}
                subject={t(T.onlyRunFor)}
                condition={audience}
                onChange={setAudience}
                advancedFallback={t(T.audienceAdvanced)}
              />
              <p className="mt-1 text-[11px] text-muted-foreground">{t(T.audienceHint)}</p>
              {audienceWarning && (
                <p className="mt-1 text-[11px] text-warning">{audienceWarning}</p>
              )}
            </div>
          </details>
        </Field>
        <Field label={t(T.sendWindow)}>
          <Select value={sendWindow} onValueChange={(v) => setSendWindow(v as SendWindow)}>
            <SelectTrigger className="w-full" aria-label={t(T.sendWindow)}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {SEND_WINDOW_TYPES.map((t) => (
                <SelectItem key={t} value={t}>
                  {intl.formatMessage(SEND_WINDOW_MESSAGES[t])}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <p className="mt-1 text-[11px] text-muted-foreground">{t(T.sendWindowHint)}</p>
        </Field>
        <details
          className="wf-disclosure wf-advanced"
          open={
            continueOnFailure ||
            frequencyCap.type !== 'unlimited' ||
            sendWindow !== 'any' ||
            workflowClass === 'customer_facing'
          }
        >
          <summary>
            <AdjustmentsHorizontalIcon className="size-4" />
            <strong>{t(M.advanced)}</strong>
            <span className="text-xs text-muted-foreground">{t(M.advancedHint)}</span>
            <ChevronDownIcon className="size-4" />
          </summary>
          <div className="mt-4 space-y-4">
            <Field label={t(T.frequencyCap)}>
              <Select
                value={frequencyCap.type}
                onValueChange={(v) => setFrequencyCapType(v as FrequencyCapType)}
              >
                <SelectTrigger size="sm" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {FREQUENCY_CAP_TYPES.map((t) => (
                    <SelectItem key={t} value={t}>
                      {intl.formatMessage(FREQUENCY_CAP_MESSAGES[t])}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {frequencyCap.type === 'once_per_days' && (
                <div className="mt-1.5 flex items-center gap-1.5">
                  <span className="text-xs text-muted-foreground">{t(T.every)}</span>
                  <ClampedIntInput
                    value={frequencyCap.days}
                    min={1}
                    max={MAX_FREQUENCY_CAP_DAYS}
                    onCommit={setFrequencyCapDays}
                    className="h-8 w-20 text-sm"
                  />
                  <span className="text-xs text-muted-foreground">{t(T.days)}</span>
                </div>
              )}
              {frequencyCap.type === 'n_total' && (
                <div className="mt-1.5 flex items-center gap-1.5">
                  <span className="text-xs text-muted-foreground">{t(T.atMost)}</span>
                  <ClampedIntInput
                    value={frequencyCap.count}
                    min={1}
                    max={MAX_FREQUENCY_CAP_COUNT}
                    onCommit={setFrequencyCapCount}
                    className="h-8 w-20 text-sm"
                  />
                  <span className="text-xs text-muted-foreground">{t(T.times)}</span>
                </div>
              )}
              <p className="mt-1 text-[11px] text-muted-foreground">{t(T.frequencyCapHint)}</p>
            </Field>
            {failureSetting}
            <Field label={t(M.type)}>
              <button
                type="button"
                aria-pressed={triggerSettings.automaticClass === true}
                className="mb-1.5 flex w-full items-center justify-between rounded-md border p-2.5 text-xs font-medium aria-pressed:border-primary"
                onClick={() =>
                  onChangeTriggerSettings({ ...triggerSettings, automaticClass: true })
                }
              >
                {t(M.automatic)}
                {triggerSettings.automaticClass === true && (
                  <span>{t(WORKFLOW_CLASS_MESSAGES[workflowClass].label)}</span>
                )}
              </button>
              <div className="space-y-1.5">
                {WORKFLOW_CLASSES.map((c) => {
                  const selected = triggerSettings.automaticClass !== true && workflowClass === c
                  return (
                    <button
                      key={c}
                      type="button"
                      onClick={() => onChangeClass(c)}
                      className={cn(
                        'relative w-full rounded-md border px-2.5 py-2 text-start transition-colors',
                        selected ? 'border-primary bg-primary/5' : 'hover:bg-muted/40'
                      )}
                    >
                      <div className="text-xs font-medium">
                        {t(WORKFLOW_CLASS_MESSAGES[c].label)}
                      </div>
                      <div className="mt-0.5 text-[11px] text-muted-foreground">
                        {t(WORKFLOW_CLASS_MESSAGES[c].description)}
                      </div>
                      {selected && (
                        <CheckIcon className="absolute top-2 end-2 size-3.5 text-primary" />
                      )}
                    </button>
                  )
                })}
              </div>
            </Field>
          </div>
        </details>
      </>
    )
  }
}
