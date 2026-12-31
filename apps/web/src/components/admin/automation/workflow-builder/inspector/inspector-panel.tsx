/**
 * The right inspector panel: dispatches on the current selection to the
 * trigger editor, a step editor (condition/branch/wait/action), the step
 * palette (an active "+" insertion point), or an empty state. Replaces every
 * Popover the dialog-based editor used to open — this is the one place all
 * step configuration lives now.
 */
import type { ComponentType } from 'react'
import { useIntl, type MessageDescriptor } from 'react-intl'
import { BoltIcon, ClockIcon, FunnelIcon, PlusIcon, ShareIcon } from '@heroicons/react/24/outline'
import { ACTION_ICONS, BLOCK_ICONS, GATE_TINT, STEP_TINT, STEP_TILE } from '../step-visuals'
import type { BuilderSelection } from '../types'
import type { TriggerSettingsDraft } from '../use-workflow-builder'
import { ActionEditor } from './action-editor'
import { BranchEditor } from './branch-editor'
import { editorMessages as M } from '../editor-messages'
import type { Split } from '../paths'
import type { StepLocation } from '../../workflow-graph'
import { CollectDataEditor } from './collect-data-editor'
import { CollectReplyEditor } from './collect-reply-editor'
import { ConditionEditor } from './condition-editor'
import { CsatEditor } from './csat-editor'
import { LetAssistantAnswerEditor } from './let-assistant-editor'
import { MessageEditor } from './message-editor'
import { StepPalette } from './palette'
import { ReplyButtonsEditor } from './reply-buttons-editor'
import { ReplyTimeEditor } from './reply-time-editor'
import { TriggerEditor } from './trigger-editor'
import { WaitEditor } from './wait-editor'
import { CARD_MESSAGES } from '../step-content'
import {
  ACTION_MESSAGES,
  BLOCK_STEP_MESSAGES,
  describeInsertionContext,
  findStepById,
  type ActionType,
  type TreeStep,
  type WorkflowClassValue,
  type WorkflowTree,
} from '../../workflow-graph'

/** The inspector's own words. */
const I = {
  json: {
    id: 'admin.automation.builder.inspector.json',
    defaultMessage: 'Editing as JSON. Switch to Visual to use the inspector panel.',
  },
  nothing: { id: 'admin.automation.builder.inspector.nothing', defaultMessage: 'Nothing to edit.' },
  select: {
    id: 'admin.automation.builder.inspector.select',
    defaultMessage: 'Select a step to edit it, or click a “+” to add one.',
  },
  addStep: { id: 'admin.automation.builder.inspector.addStep', defaultMessage: 'Add a step' },
  startsWorkflow: {
    id: 'admin.automation.builder.inspector.startsWorkflow',
    defaultMessage: 'Starts the workflow',
  },
  missing: {
    id: 'admin.automation.builder.inspector.missing',
    defaultMessage: 'This step no longer exists.',
  },
  continueOnly: {
    id: 'admin.automation.builder.inspector.continueOnly',
    defaultMessage: 'Continue only if this matches',
  },
  continueWhen: {
    id: 'admin.automation.builder.inspector.continueWhen',
    defaultMessage: 'Continue when',
  },
  branch: { id: 'admin.automation.workflows.branch', defaultMessage: 'Branch' },
  firstMatch: {
    id: 'admin.automation.builder.inspector.firstMatch',
    defaultMessage: 'First matching path runs',
  },
  disableHint: {
    id: 'admin.automation.builder.inspector.disableHint',
    defaultMessage:
      'Disables the composer for the block immediately adjacent to this step (a reply-buttons or ask-for-rating step). No effect on its own.',
  },
} satisfies Record<string, MessageDescriptor>

export function InspectorPanel({
  mode,
  tree,
  selection,
  stepIssues,
  officeTimezone,
  triggerType,
  onChangeTriggerType,
  triggerSettings,
  onChangeTriggerSettings,
  workflowClass,
  onChangeClass,
  onInsert,
  onSelect,
  onAddPath,
  onSelectInsertion,
  onUpdateStep,
}: {
  mode: 'visual' | 'json'
  tree: WorkflowTree | null
  selection: BuilderSelection
  stepIssues: ReadonlyMap<string, MessageDescriptor>
  officeTimezone?: string
  triggerType: string
  onChangeTriggerType: (v: string) => void
  triggerSettings: TriggerSettingsDraft
  onChangeTriggerSettings: (v: TriggerSettingsDraft) => void
  workflowClass: WorkflowClassValue
  onChangeClass: (v: WorkflowClassValue) => void
  onInsert: (kind: TreeStep['kind'], actionType?: ActionType) => void
  onSelect: (id: string, pathKey?: string) => void
  onAddPath: (step: Split, otherwise?: boolean) => void
  onSelectInsertion: (location: StepLocation, index: number) => void
  onUpdateStep: (updater: (step: TreeStep) => TreeStep) => void
}) {
  const intl = useIntl()
  const t = (message: MessageDescriptor) => intl.formatMessage(message)
  if (mode === 'json') return <InspectorEmpty message={t(I.json)} />
  if (!tree) return <InspectorEmpty message={t(I.nothing)} />
  if (!selection) return <InspectorEmpty message={t(I.select)} />
  if (selection.kind === 'insert') {
    return (
      <div className="flex flex-1 flex-col overflow-y-auto">
        <InspectorHeader
          icon={PlusIcon}
          tint={STEP_TINT}
          title={t(I.addStep)}
          subtitle={describeInsertionContext(intl, tree, selection.location, selection.index)}
        />
        <StepPalette
          onInsert={onInsert}
          workflowClass={
            triggerSettings.automaticClass === true ? 'customer_facing' : workflowClass
          }
          triggerType={triggerType}
        />
      </div>
    )
  }

  if (selection.id === tree.triggerId) {
    return (
      <div className="flex flex-1 flex-col overflow-y-auto">
        <InspectorHeader
          icon={BoltIcon}
          tint="bg-primary/10 text-primary"
          title={t(CARD_MESSAGES.trigger)}
          subtitle={t(I.startsWorkflow)}
        />
        <div className="p-3">
          <TriggerEditor
            officeTimezone={officeTimezone}
            triggerType={triggerType}
            onChangeTriggerType={onChangeTriggerType}
            triggerSettings={triggerSettings}
            onChangeTriggerSettings={onChangeTriggerSettings}
            workflowClass={workflowClass}
            onChangeClass={onChangeClass}
          />
        </div>
      </div>
    )
  }

  const found = findStepById(tree, selection.id)
  if (!found) return <InspectorEmpty message={t(I.missing)} />
  const { step } = found
  const issueMessage = stepIssues.get(step.id)
  const issue = issueMessage ? t(issueMessage) : undefined

  if (step.kind === 'condition') {
    return (
      <div className="flex flex-1 flex-col overflow-y-auto">
        <InspectorHeader
          icon={FunnelIcon}
          tint={GATE_TINT}
          title={t(CARD_MESSAGES.condition)}
          subtitle={t(I.continueOnly)}
        />
        <div className="p-3">
          <ConditionEditor
            triggerType={triggerType}
            subject={t(I.continueWhen)}
            condition={step.condition}
            onChange={(condition) =>
              onUpdateStep((s) => (s.kind === 'condition' ? { ...s, condition } : s))
            }
          />
        </div>
      </div>
    )
  }

  if (step.kind === 'branch') {
    return (
      <div className="flex flex-1 flex-col overflow-y-auto">
        <InspectorHeader
          icon={ShareIcon}
          tint={GATE_TINT}
          title={selection.pathKey ? t(M.editPath) : t(M.split)}
          subtitle={t(I.firstMatch)}
        />
        <div className="p-3">
          <BranchEditor
            step={step}
            triggerType={triggerType}
            location={found.location}
            pathKey={selection.pathKey}
            onSelect={onSelect}
            onAddPath={onAddPath}
            onInsert={onSelectInsertion}
            onChange={(next) => onUpdateStep(() => next)}
          />
        </div>
      </div>
    )
  }

  if (step.kind === 'wait') {
    return (
      <div className="flex flex-1 flex-col overflow-y-auto">
        <InspectorHeader
          icon={ClockIcon}
          tint={STEP_TINT}
          title={t(CARD_MESSAGES.wait)}
          subtitle={t(CARD_MESSAGES.action)}
        />
        <div className="p-3">
          <WaitEditor
            seconds={step.seconds}
            onChange={(seconds) => onUpdateStep((s) => (s.kind === 'wait' ? { ...s, seconds } : s))}
          />
        </div>
      </div>
    )
  }

  // ── Conversational block kinds (Phase C, slice C-5) ─────────────────────
  if (step.kind !== 'action') {
    const header = (
      <InspectorHeader
        icon={BLOCK_ICONS[step.kind]}
        tint={STEP_TILE}
        title={t(BLOCK_STEP_MESSAGES[step.kind])}
        subtitle={t(CARD_MESSAGES.message)}
      />
    )
    const body = (
      <div className="space-y-2.5 p-3">
        {issue && (
          <p className="rounded-md bg-warning/10 px-2.5 py-1.5 text-xs text-warning">{issue}</p>
        )}
        {step.kind === 'message' && (
          <MessageEditor step={step} onChange={(next) => onUpdateStep(() => next)} />
        )}
        {step.kind === 'send_ticket_form' && (
          <MessageEditor step={step} onChange={(next) => onUpdateStep(() => next)} />
        )}
        {step.kind === 'show_reply_time' && <ReplyTimeEditor />}
        {step.kind === 'disable_composer' && (
          <p className="text-xs text-muted-foreground">{t(I.disableHint)}</p>
        )}
        {step.kind === 'let_assistant_answer' && (
          <LetAssistantAnswerEditor step={step} onChange={(next) => onUpdateStep(() => next)} />
        )}
        {step.kind === 'reply_buttons' && (
          <ReplyButtonsEditor step={step} onChange={(next) => onUpdateStep(() => next)} />
        )}
        {step.kind === 'collect_data' && (
          <CollectDataEditor step={step} onChange={(next) => onUpdateStep(() => next)} />
        )}
        {step.kind === 'collect_reply' && (
          <CollectReplyEditor step={step} onChange={(next) => onUpdateStep(() => next)} />
        )}
        {step.kind === 'request_csat' && (
          <CsatEditor step={step} onChange={(next) => onUpdateStep(() => next)} />
        )}
      </div>
    )
    return (
      <div className="flex flex-1 flex-col overflow-y-auto">
        {header}
        {body}
      </div>
    )
  }

  return (
    <div className="flex flex-1 flex-col overflow-y-auto">
      <InspectorHeader
        icon={ACTION_ICONS[step.action.type]}
        tint={STEP_TINT}
        title={t(ACTION_MESSAGES[step.action.type])}
        subtitle={t(CARD_MESSAGES.action)}
      />
      <div className="space-y-2.5 p-3">
        {issue && (
          <p className="rounded-md bg-warning/10 px-2.5 py-1.5 text-xs text-warning">{issue}</p>
        )}
        <ActionEditor
          action={step.action}
          triggerType={triggerType}
          officeTimezone={officeTimezone}
          onChange={(action) => onUpdateStep((s) => (s.kind === 'action' ? { ...s, action } : s))}
        />
      </div>
    </div>
  )
}

function InspectorHeader({
  icon: Icon,
  tint,
  title,
  subtitle,
}: {
  icon: ComponentType<{ className?: string }>
  tint: string
  title: string
  subtitle: string
}) {
  return (
    <div className="wf-inspector-heading sticky top-0 z-10 flex items-center gap-2.5 border-b border-border/50 bg-background px-3 py-3">
      <span className={`flex size-8 shrink-0 items-center justify-center rounded-md ${tint}`}>
        <Icon className="size-4" />
      </span>
      <div className="min-w-0">
        <h2 className="text-sm font-semibold">{title}</h2>
        <div className="truncate text-xs text-muted-foreground">{subtitle}</div>
      </div>
    </div>
  )
}

function InspectorEmpty({ message }: { message: string }) {
  return (
    <div className="flex flex-1 items-center justify-center p-6 text-center text-xs text-muted-foreground">
      {message}
    </div>
  )
}
