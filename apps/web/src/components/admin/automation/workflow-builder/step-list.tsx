import { Fragment, useState, type ReactNode } from 'react'
import { useIntl, type MessageDescriptor } from 'react-intl'
import { useQuery } from '@tanstack/react-query'
import {
  ArrowDown,
  ArrowRight,
  CheckCircle2,
  ChevronRight,
  CircleAlert,
  Clock,
  Filter,
  GitFork,
  Mail,
  Plus,
  Settings2,
  Users,
  X,
  Zap,
} from 'lucide-react'
import { cn } from '@/lib/shared/utils'
import { settingsQueries } from '@/lib/client/queries/settings'
import { assistantWaitMinutes } from '@/lib/shared/workflows/abandoned-auto-close'
import type { WorkflowVisit } from '@/lib/shared/workflows/graph'
import { useEntityLabels } from './entities'
import { ACTION_ICONS, BLOCK_ICONS, ConfirmDeleteDialog } from './step-visuals'
import { editorMessages as M } from './editor-messages'
import { assignedTeam, describeSplit, type Split } from './paths'
import { BRANCH_EDITOR_MESSAGES as B } from './inspector/messages'
import { CARD_MESSAGES, named, type StepNodeData } from './step-content'
import { walkStepList, type Insertion, type StepListInput, type StepListItem } from './tree-walk'
import { pathNeedsSetup, type StepLocation } from '../workflow-graph'
import type { BuilderSelection } from './types'

const ICONS = {
  ...ACTION_ICONS,
  ...BLOCK_ICONS,
  trigger: Zap,
  branch: GitFork,
  condition: Filter,
  wait: Clock,
}

export interface StepListProps extends Omit<
  StepListInput,
  'intl' | 'labels' | 'selectedId' | 'assistantEscalateMinutes' | 'stepIssues'
> {
  selection: BuilderSelection
  stepIssues: ReadonlyMap<string, MessageDescriptor | string>
  onSelectNode: (id: string, pathKey?: string) => void
  onSelectInsertion: (location: StepLocation, index: number) => void
  onRemoveStep: (id: string) => void
  onAddPath?: (step: Split) => void
  trace?: WorkflowVisit[]
  flow?: boolean
}

function Indicator({
  warn,
  hit,
  children,
}: {
  warn?: boolean
  hit?: boolean
  children?: ReactNode
}) {
  if (warn) return <CircleAlert className="size-4 text-warning" />
  if (hit) return <CheckCircle2 className="size-4 text-success" />
  return children ?? <ChevronRight className="size-4 text-muted-foreground rtl:rotate-180" />
}

function Insert({
  actions,
  point,
  end = false,
}: {
  actions: StepListProps
  point: Insertion
  end?: boolean
}) {
  const intl = useIntl()
  const label = intl.formatMessage(
    end ? { id: 'automation.builder.addStep', defaultMessage: 'Add step' } : M.insert
  )
  const sel = actions.selection
  const selected =
    sel?.kind === 'insert' &&
    sel.index === point.index &&
    JSON.stringify(sel.location) === JSON.stringify(point.location)
  return (
    <div className={cn('wf-connector', end && 'wf-tail')}>
      <button
        type="button"
        title={label}
        aria-label={label}
        aria-pressed={selected}
        onClick={() => actions.onSelectInsertion(point.location, point.index)}
      >
        <Plus size={15} />
        {end && label}
      </button>
    </div>
  )
}

function Card({
  actions,
  data,
  title = data.title,
  hint,
  branch = false,
}: {
  actions: StepListProps
  data: StepNodeData
  title?: string
  hint?: string
  branch?: boolean
}) {
  const intl = useIntl()
  const [confirm, setConfirm] = useState(false)
  const Icon = ICONS[data.icon]
  const trigger = data.icon === 'trigger'
  const hit = actions.trace?.some((v) => v.nodeId === data.stepId)
  const msg = actions.stepIssues.get(trigger ? 'trigger-audience' : data.stepId) ?? data.warning
  const issue = typeof msg === 'string' ? msg : msg && intl.formatMessage(msg)
  const selected =
    data.selected && !(actions.selection?.kind === 'node' && actions.selection.pathKey)
  const detail =
    issue ||
    hint ||
    [data.meta, ...(data.chips ?? []).map((c) => c.label)].filter(Boolean).join(' · ')
  const channels = data.sections?.[0]?.chips.map((c) => c.label).join(', ')
  const filters = data.sections
    ?.slice(actions.triggerFrequencyCap ? 1 : 2)
    .map((s) => s.chips.map((c) => c.label).join(', '))
    .join(' · ')
  const removeLabel = intl.formatMessage(
    { id: 'admin.automation.builder.canvas.deleteStep', defaultMessage: 'Delete step “{name}”' },
    { name: title }
  )
  return (
    <div className="wf-card-wrap">
      <button
        data-step-id={data.stepId}
        type="button"
        className={cn('wf-card', issue && 'border-warning/60')}
        aria-pressed={selected}
        data-hit={!!hit}
        onClick={() => actions.onSelectNode(data.stepId)}
      >
        <span className="wf-icon" data-tone={data.tone}>
          <Icon className="size-[18px]" />
        </span>
        <span className="wf-copy">
          {trigger && <small>{data.eyebrow}</small>}
          <strong>{title}</strong>
          {detail && <small className={cn(issue && 'text-warning')}>{detail}</small>}
        </span>
        {trigger && actions.triggerChannels.length > 0 && (
          <span className="wf-channel">
            {actions.triggerChannels[0] === 'email' && <Mail size={14} />}
            <span>{channels}</span>
          </span>
        )}
        <Indicator warn={!!issue} hit={hit}>
          {branch ? <Settings2 size={16} /> : null}
        </Indicator>
        {trigger && filters && <small className="wf-filters">{filters}</small>}
      </button>
      {data.deletable && (
        <button
          type="button"
          className="wf-remove"
          aria-label={removeLabel}
          title={removeLabel}
          onClick={() => (data.nestedCount ? setConfirm(true) : actions.onRemoveStep(data.stepId))}
        >
          <X size={14} />
        </button>
      )}
      {confirm && (
        <ConfirmDeleteDialog
          open
          onOpenChange={setConfirm}
          title={intl.formatMessage({
            id: 'automation.builder.deleteFork.title',
            defaultMessage: 'Delete this step?',
          })}
          description={intl.formatMessage(
            {
              id: 'automation.builder.deleteFork.description',
              defaultMessage:
                'Its paths and their {count, plural, one {# step} other {# steps}} will be removed.',
            },
            { count: data.nestedCount ?? 0 }
          )}
          onConfirm={() => actions.onRemoveStep(data.stepId)}
        />
      )}
    </div>
  )
}

function Fork({
  actions,
  item,
}: {
  actions: StepListProps
  item: Extract<StepListItem, { type: 'fork' }>
}) {
  const intl = useIntl()
  const labels = useEntityLabels()
  const { selection, flow } = actions
  const split = item.step.kind === 'branch' ? item.step : null
  const description = split && describeSplit(intl, split, labels)
  const visit = actions.trace?.find((v) => v.nodeId === item.id)
  return (
    <section className="wf-fork">
      <Card
        actions={actions}
        data={item.data}
        title={description?.title}
        hint={description?.hint}
        branch={!!split}
      />
      <div className="wf-lanes">
        {item.lanes.map((lane, i) => {
          const path = split?.paths[i]
          const first = path && assignedTeam(path)
          const warning = first && lane.items[0]?.type === 'step' && lane.items[0].data.warning
          const dest =
            warning ||
            (first &&
              named(first.teamId, labels.teams, intl.formatMessage(CARD_MESSAGES.chooseTeam)))
          const issue =
            (path && split && pathNeedsSetup(path, i, split.paths)) ||
            warning ||
            (first && actions.stepIssues.has(first.id))
          const hit = visit?.branchKey === lane.key
          const selected =
            selection?.kind === 'node' &&
            ((selection.id === item.id && selection.pathKey === lane.key) ||
              first?.id === selection.id)
          const name = description?.paths[i] ?? lane.label
          const steps = first ? lane.items.slice(1) : lane.items
          const operator = flow
            ? intl.formatMessage(M.path, { number: i + 1 })
            : intl.formatMessage(i === 0 ? CARD_MESSAGES.if : M.elseIf)
          return (
            <div key={lane.key} className="wf-lane" data-otherwise={!!path?.otherwise}>
              <button
                type="button"
                className="wf-path"
                data-hit={!!hit}
                aria-pressed={selected}
                data-path-key={lane.key}
                data-issue={!!issue}
                data-step-id={first?.id}
                onClick={() => actions.onSelectNode(item.id, path?.key)}
              >
                <span className="wf-path-label">
                  {split && !path?.otherwise && <small>{operator}</small>}
                  <strong>{name}</strong>
                </span>
                {dest && (
                  <>
                    <ArrowRight className="wf-next size-4 rtl:rotate-180" />
                    <ArrowDown className="wf-down size-4" />
                    <span className="wf-team">
                      <span className="wf-icon" data-tone="violet">
                        <Users size={15} />
                      </span>
                      <strong>{dest}</strong>
                    </span>
                  </>
                )}
                <span className="wf-path-tail">
                  <Indicator warn={!!issue} hit={hit} />
                </span>
              </button>
              {(!first || steps.length > 1 || flow || steps[0]?.type !== 'add') && (
                <div className="wf-nested">
                  <Lane items={steps} actions={actions} />
                </div>
              )}
            </div>
          )
        })}
      </div>
      {split && actions.onAddPath && (
        <div className="wf-split-foot">
          <button type="button" className="wf-add-path" onClick={() => actions.onAddPath?.(split)}>
            <Plus size={15} />
            {intl.formatMessage(B.addPath)}
          </button>
        </div>
      )}
    </section>
  )
}

function Lane({ items, actions }: { items: StepListItem[]; actions: StepListProps }) {
  const intl = useIntl()
  return items.map((item) => {
    if (item.type === 'end')
      return (
        <small key="end" className="wf-end">
          {intl.formatMessage({ id: 'automation.builder.end', defaultMessage: 'End' })}
        </small>
      )
    if (item.type === 'add')
      return <Insert key="add" actions={actions} point={item.insertion} end />
    return (
      <Fragment key={'step-' + item.id}>
        <Insert actions={actions} point={item.insertionBefore} />
        {item.type === 'fork' ? (
          <Fork actions={actions} item={item} />
        ) : (
          <Card actions={actions} data={item.data} />
        )}
      </Fragment>
    )
  })
}

export function StepList(props: StepListProps) {
  const intl = useIntl()
  const labels = useEntityLabels()
  const autoClose = useQuery(settingsQueries.workflowAbandonedAutoClose())
  const doc = walkStepList({
    ...props,
    intl,
    labels,
    selectedId: props.selection?.kind === 'node' ? props.selection.id : null,
    assistantEscalateMinutes: assistantWaitMinutes(autoClose.data),
  })
  return (
    <>
      <Card data={doc.trigger} actions={props} />
      <Lane items={doc.items} actions={props} />
    </>
  )
}
