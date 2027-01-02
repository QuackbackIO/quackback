import { useEffect, useRef, useState } from 'react'
import {
  CheckCircle2,
  CircleAlert,
  Clock,
  FlaskConical,
  Forward,
  Info,
  RotateCw,
} from 'lucide-react'
import { useIntl } from 'react-intl'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Popover, PopoverTrigger, PopoverContent } from '@/components/ui/popover'
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectItem,
} from '@/components/ui/select'
import {
  conditionSummary,
  isConditionField,
  findStepById,
  resolveConditionField,
  MESSAGE_CARRYING_TRIGGER_TYPES,
  type ConditionField,
  type WorkflowTree,
} from '../workflow-graph'
import { routingMessages as R } from './routing-messages'
import { editorMessages as M } from './editor-messages'
import { useEntityLabels, useWorkflowEntities } from './entities'
import { WORKFLOW_SKIPS } from '../workflow-messages'
import { CARD_MESSAGES, missingAssignment } from './step-content'
import { describeSplit } from './paths'
import {
  initialSample,
  matchSampleRecipient,
  sampleMailboxes,
  runSample,
  sampleContext,
  type SampleResult,
  type SampleRecipient,
  type Target,
} from './sample'
import type { WorkflowBuilderState } from './use-workflow-builder'

function SampleField({
  field,
  value,
  onChange,
}: {
  field: ConditionField
  value: string
  onChange: (v: string) => void
}) {
  const intl = useIntl()
  const labels = useEntityLabels()
  const { label, options, kind, placeholder } = resolveConditionField(
    intl,
    field,
    labels.attributes,
    labels.teams,
    labels.personAttributes,
    labels.companyAttributes,
    labels.ticketTypes
  )
  const choices =
    kind === 'boolean'
      ? [
          { value: 'true', label: intl.formatMessage(CARD_MESSAGES.yes) },
          { value: 'false', label: intl.formatMessage(CARD_MESSAGES.no) },
        ]
      : options
  return (
    <div className="grid min-w-0 gap-2 text-[13px]">
      <span className="font-medium">{label}</span>
      {choices?.length ? (
        <Select value={value} onValueChange={onChange}>
          <SelectTrigger className="w-full" aria-label={label}>
            <SelectValue
              placeholder={
                placeholder ??
                intl.formatMessage({
                  id: 'admin.shell.attributeValueInput.none',
                  defaultMessage: 'None',
                })
              }
            />
          </SelectTrigger>
          <SelectContent>
            {value && !choices.some((c) => c.value === value) && (
              <SelectItem value={value}>{value}</SelectItem>
            )}
            {field !== 'conversation.channel' &&
              field !== 'conversation.status' &&
              field !== 'conversation.priority' &&
              field !== 'office_hours' && (
                <SelectItem value="">
                  {intl.formatMessage({
                    id: 'admin.shell.attributeValueInput.none',
                    defaultMessage: 'None',
                  })}
                </SelectItem>
              )}
            {choices.map((c) => (
              <SelectItem key={c.value} value={c.value}>
                {c.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      ) : (
        <Input
          aria-label={label}
          placeholder={placeholder}
          value={value}
          type={kind === 'number' ? 'number' : 'text'}
          onChange={(e) => onChange(e.target.value)}
        />
      )}
    </div>
  )
}

function Receipt({
  channel,
  recipient,
  result,
  b,
  tree,
  onSelect,
}: {
  channel: string
  recipient?: SampleRecipient
  result: SampleResult
  b: WorkflowBuilderState
  tree: WorkflowTree
  onSelect: (id: string, key?: string) => void
}) {
  const intl = useIntl()
  const t = intl.formatMessage
  const labels = useEntityLabels()
  const channelLabel =
    resolveConditionField(intl, 'conversation.channel').options?.find((o) => o.value === channel)
      ?.label ?? channel
  const failed = result.filter
  const reason = !failed
    ? null
    : failed === 'channels'
      ? t(CARD_MESSAGES.channels)
      : failed === 'sendWindow'
        ? t(CARD_MESSAGES.sendWindow)
        : conditionSummary(
            intl,
            failed,
            labels.attributes,
            labels.teams,
            labels.personAttributes,
            labels.companyAttributes,
            labels.ticketTypes
          )
  const forwarding = recipient?.header === 'forwarded'
  const matched = result.status === 'completed' || result.status === 'waiting'
  const Icon =
    !matched || result.missed
      ? CircleAlert
      : result.status === 'waiting'
        ? Clock
        : forwarding
          ? Forward
          : CheckCircle2
  const title = result.missed
    ? M.triggerMismatch
    : result.status === 'filtered'
      ? M.notEligible
      : result.status === 'incomplete'
        ? M.testBlocked
        : result.status === 'halted'
          ? M.noPath
          : result.status === 'waiting'
            ? M.pausedAt
            : forwarding
              ? R.forwardPreview
              : M.matched
  return (
    <section
      className="wf-receipt"
      data-match={matched && !result.missed}
      aria-live="polite"
      data-forwarded={forwarding || undefined}
    >
      <strong>
        <Icon size={16} />
        {t(title)}
      </strong>
      {forwarding && (
        <p className="mt-1">
          {t(R.forwardedTo, { address: <bdi dir="ltr">{recipient.address}</bdi> })}
        </p>
      )}
      <ol>
        {reason && (
          <li>
            <button type="button" onClick={() => onSelect(tree.triggerId)}>
              {reason}
            </button>
          </li>
        )}
        {result.trace.map((v) => {
          const entry = b.outline.find((e) => e.kind !== 'path-header' && e.id === v.nodeId)
          const step = findStepById(tree, v.nodeId)?.step
          // A roster refresh can add or clear a warning while the receipt is open.
          const skipReason =
            step?.kind === 'action' &&
            (step.action.type === 'assign_team' || step.action.type === 'assign_agent')
              ? missingAssignment(step.action, labels)
              : v.skipReason
          const pathIndex =
            step?.kind === 'branch' ? step.paths.findIndex((p) => p.key === v.branchKey) : -1
          const path =
            step?.kind === 'branch' && pathIndex >= 0
              ? describeSplit(intl, step, labels).paths[pathIndex]
              : null
          return (
            <li key={v.nodeId}>
              <button type="button" onClick={() => onSelect(v.nodeId, v.branchKey)}>
                {path ?? entry?.label}
                {skipReason && <> · {t(WORKFLOW_SKIPS[skipReason])}</>}
                {entry?.kind === 'trigger' && channelLabel && <> · {channelLabel}</>}
              </button>
            </li>
          )
        })}
      </ol>
      {recipient && (
        <div className="space-y-1 border-t border-border/60 pt-2 [overflow-wrap:anywhere]">
          {!forwarding && (
            <p>
              {t(R.received)} · <bdi dir="ltr">{recipient.address}</bdi>{' '}
              <span className="text-muted-foreground">
                ({t(recipient.header === 'cc' ? R.testCc : R.testTo)})
              </span>
            </p>
          )}
          <p>
            {recipient.replyFrom
              ? t(recipient.byAddress && !recipient.permitted ? R.verify : R.send, {
                  address: (
                    <bdi dir="ltr" className="select-all">
                      {recipient.replyFrom}
                    </bdi>
                  ),
                })
              : t(R.notSent)}
          </p>
        </div>
      )}
    </section>
  )
}

export function SamplePanel({
  builder: b,
  tree,
  target,
  onResult,
  onSelect,
}: {
  builder: WorkflowBuilderState
  tree: WorkflowTree
  target?: Target
  onResult: (result: SampleResult | null) => void
  onSelect: (id: string, key?: string) => void
}) {
  const intl = useIntl()
  const t = intl.formatMessage
  const labels = useEntityLabels()
  const { attributes } = useWorkflowEntities()
  const [sample, setSample] = useState(() =>
    initialSample(tree, b.triggerSettings, target, b.triggerType, b.recipients, b.officeTimezone)
  )
  const [cc, setCc] = useState('')
  const mail =
    'conversation.inbound_address' in sample && sample['conversation.channel'] === 'email'
  const recipient = mail
    ? matchSampleRecipient(sample['conversation.inbound_address'] ?? '', cc, b.recipients ?? [])
    : undefined
  const destination = b.recipients?.find((row) => row.platform)
  const canTest = !mail || (!b.recipientError && !!b.recipients?.length && recipient !== undefined)

  function evaluate(address: SampleRecipient | null | undefined) {
    if (address === null) return { result: null }
    const result = runSample(
      tree,
      b.triggerSettings,
      sampleContext(
        b.triggerType,
        {
          ...sample,
          'conversation.inbound_address': address?.address ?? '',
        },
        b.officeTimezone,
        new Date(),
        attributes.filter((a) => a.fieldType === 'date_time').map((a) => a.key)
      ),
      b.stepIssues,
      target,
      labels
    )
    return { result, recipient: address }
  }

  const [preview, setPreview] = useState(() => (target && canTest ? evaluate(recipient) : null))
  const body = useRef<HTMLDivElement>(null)
  const result = preview?.result ?? null
  useEffect(() => onResult(result), [onResult, result])

  const run = (address: SampleRecipient | null | undefined) => {
    setPreview(evaluate(address))
    body.current?.scrollTo(0, 0)
  }
  const fields = Object.keys(sample)
    .filter(isConditionField)
    .filter(
      (field) =>
        !field.startsWith('message.') ||
        (MESSAGE_CARRYING_TRIGGER_TYPES as readonly string[]).includes(b.triggerType)
    )
  return (
    <>
      <h2 className="wf-inspector-heading">{t(M.testWorkflow)}</h2>
      <div className="wf-test" ref={body}>
        {preview && !preview.result ? (
          <section className="wf-receipt" aria-live="polite">
            <strong>
              <CircleAlert size={16} />
              {t(R.unrecognized)}
            </strong>
            <p className="mt-2">{t(R.testUnknown)}</p>
            {destination && (
              <button
                type="button"
                className="mt-3 font-medium text-foreground underline underline-offset-4"
                onClick={() => run({ ...destination, header: 'forwarded' })}
              >
                {t(R.testForward, { address: <bdi dir="ltr">{destination.address}</bdi> })}
              </button>
            )}
          </section>
        ) : preview?.result ? (
          <Receipt
            channel={sample['conversation.channel'] ?? ''}
            recipient={preview.recipient}
            b={b}
            tree={tree}
            result={preview.result}
            onSelect={onSelect}
          />
        ) : (
          <p>{t(M.testIntro)}</p>
        )}
        {fields.map((field) =>
          field === 'conversation.inbound_address' ? (
            mail && (
              <div key={field} className="space-y-3">
                <label className="grid gap-1.5">
                  <span className="font-medium">{t(R.testTo)}</span>
                  <Input
                    type="text"
                    autoComplete="off"
                    dir="ltr"
                    list="wf-recipients"
                    value={sample[field] ?? ''}
                    onChange={(e) => {
                      setSample({ ...sample, [field]: e.target.value })
                      setPreview(null)
                    }}
                  />
                </label>
                <label className="grid gap-1.5">
                  <span className="font-medium">{t(R.testCc)}</span>
                  <Input
                    type="text"
                    autoComplete="off"
                    dir="ltr"
                    list="wf-recipients"
                    value={cc}
                    onChange={(e) => {
                      setCc(e.target.value)
                      setPreview(null)
                    }}
                  />
                </label>
                {([sample[field] ?? '', cc] as const).map((value, i) => {
                  const parsed = sampleMailboxes(value)
                  return parsed.length > 1 || (parsed.length && value.includes('<')) ? (
                    <p key={i} className="text-xs text-muted-foreground [overflow-wrap:anywhere]">
                      {t(i ? R.testCc : R.testTo)} · <bdi dir="ltr">{parsed.join(', ')}</bdi>
                    </p>
                  ) : null
                })}
                <datalist id="wf-recipients">
                  {b.recipients?.map((o) => (
                    <option
                      key={o.address}
                      value={o.address}
                      label={o.platform ? t(R.testPlatform) : undefined}
                    />
                  ))}
                </datalist>
                <p className="text-xs leading-relaxed text-muted-foreground">
                  {b.recipientError ? (
                    t(R.addressesError)
                  ) : b.recipients?.length === 0 ? (
                    t(R.noAddress)
                  ) : !canTest ? (
                    t(R.noReceipt)
                  ) : (
                    <>
                      {t(R.testAddress)} {t(R.hint)}
                    </>
                  )}
                </p>
              </div>
            )
          ) : (
            <SampleField
              key={field}
              field={field}
              value={sample[field] ?? ''}
              onChange={(value) => {
                setSample({ ...sample, [field]: value })
                setPreview(null)
              }}
            />
          )
        )}
      </div>
      <div className="wf-inspector-foot">
        <Popover>
          <PopoverTrigger className="inline-flex min-w-28 flex-1 items-center gap-1.5 rounded-sm text-start text-[11.5px] hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50">
            <Info aria-hidden size={14} className="shrink-0" />
            {t(M.noSend)}
          </PopoverTrigger>
          <PopoverContent side="top" align="start" className="w-60 p-3 text-xs leading-relaxed">
            {t(M.sampleLimit)}
          </PopoverContent>
        </Popover>
        <Button
          size="sm"
          disabled={!canTest || preview?.result === null}
          onClick={() =>
            run(
              preview?.recipient?.header === 'forwarded' && destination
                ? { ...destination, header: 'forwarded' }
                : recipient
            )
          }
        >
          {result ? <RotateCw /> : <FlaskConical />}
          {t(result ? M.retry : M.runTest)}
        </Button>
      </div>
    </>
  )
}
