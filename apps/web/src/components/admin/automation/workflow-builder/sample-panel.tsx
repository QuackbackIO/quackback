import { useEffect, useRef, useState } from 'react'
import { CheckCircle2, CircleAlert, Clock, FlaskConical, Info, RotateCw } from 'lucide-react'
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
import { editorMessages as M } from './editor-messages'
import { useEntityLabels } from './entities'
import { CARD_MESSAGES } from './step-content'
import { describeSplit } from './paths'
import { initialSample, runSample, sampleContext, type SampleResult, type Target } from './sample'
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
  result,
  b,
  tree,
  onSelect,
}: {
  channel: string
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
  const matched = result.status === 'completed' || result.status === 'waiting'
  const Icon =
    !matched || result.missed ? CircleAlert : result.status === 'waiting' ? Clock : CheckCircle2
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
            : M.matched
  return (
    <section className="wf-receipt" data-match={matched && !result.missed} aria-live="polite">
      <strong>
        <Icon size={16} />
        {t(title)}
      </strong>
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
                {entry?.kind === 'trigger' && channelLabel && <> · {channelLabel}</>}
              </button>
            </li>
          )
        })}
      </ol>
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
  const [sample, setSample] = useState(() =>
    initialSample(tree, b.triggerSettings, target, b.triggerType)
  )
  const evaluate = () =>
    runSample(tree, b.triggerSettings, sampleContext(b.triggerType, sample), b.stepIssues, target)
  const [result, setResult] = useState<SampleResult | null>(() => (target ? evaluate() : null))
  const body = useRef<HTMLDivElement>(null)
  useEffect(() => onResult(result), [onResult, result])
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
        {result ? (
          <Receipt
            channel={sample['conversation.channel'] ?? ''}
            b={b}
            tree={tree}
            result={result}
            onSelect={onSelect}
          />
        ) : (
          <p>{t(M.testIntro)}</p>
        )}
        {fields.map((field) => (
          <SampleField
            key={field}
            field={field}
            value={sample[field] ?? ''}
            onChange={(value) => {
              setSample({ ...sample, [field]: value })
              setResult(null)
            }}
          />
        ))}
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
          onClick={() => {
            setResult(evaluate())
            body.current?.scrollTo(0, 0)
          }}
        >
          {result ? <RotateCw /> : <FlaskConical />}
          {t(result ? M.retry : M.runTest)}
        </Button>
      </div>
    </>
  )
}
