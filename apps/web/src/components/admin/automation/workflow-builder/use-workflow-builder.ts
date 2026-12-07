/**
 * State for the fullscreen workflow builder route (support platform §4.6):
 * the editable draft (name, class, trigger, trigger settings, step graph),
 * the current selection (a node to edit, an insertion point to fill, or
 * nothing), dirty tracking, and the explicit Save / Set live / Pause actions.
 * One hook so the top bar, outline, canvas, and inspector all read and mutate
 * the same tree/graph domain instead of threading a dozen props between siblings.
 */
import { useCallback, useMemo, useState } from 'react'
import { useIntl, type MessageDescriptor } from 'react-intl'
import { toast } from 'sonner'
import type { WorkflowDTO } from '@/lib/server/functions/workflows'
import { useUpdateWorkflow, useSetWorkflowStatus } from '@/lib/client/mutations/workflows'
import { useEntityLabels } from './entities'
import type { BuilderSelection } from './types'
import { BUILDER_TOAST_MESSAGES as TOAST } from './builder-messages'
import {
  collectStepIssues,
  createStep,
  draftIssues,
  draftToGraphJson,
  deriveOutline,
  graphToTree,
  initialGraphDraft,
  insertStepAt,
  parseWorkflowGraphText,
  removeStepById,
  sanitizeAudience,
  sanitizeBreachLeadMinutes,
  sanitizeFrequencyCap,
  sanitizeInactivityMinutes,
  sanitizeSendWindow,
  treeToGraph,
  triggerText,
  updateStepById,
  type ActionType,
  type GraphDraft,
  type StepLocation,
  type TreeStep,
  type TriggerType,
  type WorkflowClassValue,
  type WorkflowStatusValue,
} from '../workflow-graph'

/** Free-form trigger settings, with `channels` pulled out for the checkboxes
 *  (unrecognized keys, e.g. a frequency cap, round-trip untouched). */
export interface TriggerSettingsDraft {
  channels: string[]
  [key: string]: unknown
}

/** Builds the editable draft from a stored row's settings, sanitizing a
 *  `frequencyCap`/`audience`/`sendWindow` that doesn't parse against its own
 *  schema (any non-UI writer, or a value predating a bounds tightening) down
 *  to "unset" instead of carrying a shape the server rejects. See save()'s
 *  dirty-gate for why a bad stored value would otherwise brick every future
 *  save. */
function toTriggerSettingsDraft(raw: Record<string, unknown>): TriggerSettingsDraft {
  const channels = Array.isArray(raw.channels)
    ? raw.channels.filter((c): c is string => typeof c === 'string')
    : []
  const draft: TriggerSettingsDraft = { ...raw, channels }
  const frequencyCap = sanitizeFrequencyCap(raw.frequencyCap)
  if (frequencyCap === undefined) delete draft.frequencyCap
  else draft.frequencyCap = frequencyCap
  const audience = sanitizeAudience(raw.audience)
  if (audience === undefined) delete draft.audience
  else draft.audience = audience
  const sendWindow = sanitizeSendWindow(raw.sendWindow)
  if (sendWindow === undefined) delete draft.sendWindow
  else draft.sendWindow = sendWindow
  const inactivityMinutes = sanitizeInactivityMinutes(raw.inactivityMinutes)
  if (inactivityMinutes === undefined) delete draft.inactivityMinutes
  else draft.inactivityMinutes = inactivityMinutes
  const breachLeadMinutes = sanitizeBreachLeadMinutes(raw.breachLeadMinutes)
  if (breachLeadMinutes === undefined) delete draft.breachLeadMinutes
  else draft.breachLeadMinutes = breachLeadMinutes
  return draft
}

/** Order-independent structural equality for JSON-safe values (the shape
 *  triggerSettings drafts are made of). JSON.stringify would falsely flag two
 *  equivalent settings objects as "changed" if their keys landed in a
 *  different order (e.g. after a spread-through round trip), which would
 *  defeat the dirty-gate in save() below. */
function jsonEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (Array.isArray(a) || Array.isArray(b)) {
    return (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((v, i) => jsonEqual(v, b[i]))
    )
  }
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    const aRecord = a as Record<string, unknown>
    const bRecord = b as Record<string, unknown>
    const aKeys = Object.keys(aRecord)
    const bKeys = Object.keys(bRecord)
    return aKeys.length === bKeys.length && aKeys.every((k) => jsonEqual(aRecord[k], bRecord[k]))
  }
  return false
}

export function useWorkflowBuilder(workflow: WorkflowDTO) {
  const intl = useIntl()
  const labels = useEntityLabels()
  const updateMutation = useUpdateWorkflow()
  const statusMutation = useSetWorkflowStatus()

  const [name, setName] = useState(workflow.name)
  const [workflowClass, setWorkflowClass] = useState<WorkflowClassValue>(
    workflow.class as WorkflowClassValue
  )
  // The as-loaded values, kept around only to dirty-gate save()'s payload
  // (never re-derived after mount, same as every other seeded-from-the-row
  // state below): a legacy/unknown triggerType (the manager UI's "Other"
  // bucket) or a frequencyCap that predates a bounds tightening would
  // otherwise fail the server's closed-enum / discriminated-union validation
  // on EVERY save, even a plain rename, if sent back unchanged.
  const [loadedTriggerType] = useState(workflow.triggerType)
  const [loadedTriggerSettings] = useState<TriggerSettingsDraft>(() =>
    toTriggerSettingsDraft(workflow.triggerSettings)
  )
  const [triggerType, setTriggerType] = useState(loadedTriggerType)
  const [triggerSettings, setTriggerSettings] =
    useState<TriggerSettingsDraft>(loadedTriggerSettings)
  const [graphDraft, setGraphDraft] = useState<GraphDraft>(() => initialGraphDraft(workflow.graph))
  const [status, setLocalStatus] = useState<WorkflowStatusValue>(
    workflow.status as WorkflowStatusValue
  )
  const [dirty, setDirty] = useState(false)
  const [selection, setSelection] = useState<BuilderSelection>(null)
  const [outlineCollapsed, setOutlineCollapsed] = useState(false)
  const [toggleError, setToggleError] = useState<string | null>(null)
  // Version history + dry-run preview sheets (support platform §4.6 version
  // history + rollback / dry-run preview) — top-bar buttons open these; both
  // sheets read `dirty` themselves to disable their action while the draft
  // has unsaved changes (see version-history-sheet.tsx / preview-panel.tsx).
  const [historySheetOpen, setHistorySheetOpen] = useState(false)
  const [previewSheetOpen, setPreviewSheetOpen] = useState(false)

  const changeName = useCallback((next: string) => {
    setName(next)
    setDirty(true)
  }, [])
  const changeClass = useCallback((next: WorkflowClassValue) => {
    setWorkflowClass(next)
    setDirty(true)
  }, [])
  const changeTriggerType = useCallback((next: string) => {
    setTriggerType(next)
    setDirty(true)
  }, [])
  const changeTriggerSettings = useCallback((next: TriggerSettingsDraft) => {
    setTriggerSettings(next)
    setDirty(true)
  }, [])
  const changeGraphDraft = useCallback((next: GraphDraft) => {
    setToggleError(null)
    setGraphDraft(next)
    setDirty(true)
  }, [])

  // Visual <-> JSON toggle (same rules as the dialog editor's "Edit as JSON"):
  // JSON always renders; visual only renders when the graph is tree-shaped.
  const setEditorMode = useCallback(
    (mode: 'visual' | 'json') => {
      setSelection(null)
      if (mode === 'json') {
        if (graphDraft.mode !== 'visual') return
        changeGraphDraft({
          mode: 'json',
          text: JSON.stringify(treeToGraph(graphDraft.tree), null, 2),
        })
        return
      }
      if (graphDraft.mode !== 'json') return
      const parsed = parseWorkflowGraphText(graphDraft.text)
      if (!parsed.ok) return setToggleError(parsed.error)
      const tree = graphToTree(parsed.value)
      if (!tree.ok) {
        return setToggleError(`The visual builder needs a single tree of paths: ${tree.error}.`)
      }
      changeGraphDraft({ mode: 'visual', tree: tree.value })
    },
    [graphDraft, changeGraphDraft]
  )

  const selectNode = useCallback((id: string) => setSelection({ kind: 'node', id }), [])
  const selectInsertion = useCallback(
    (location: StepLocation, index: number) => setSelection({ kind: 'insert', location, index }),
    []
  )
  const clearSelection = useCallback(() => setSelection(null), [])

  const insertAtSelection = useCallback(
    (kind: TreeStep['kind'], actionType?: ActionType) => {
      if (graphDraft.mode !== 'visual' || selection?.kind !== 'insert') return
      const step = createStep(graphDraft.tree, kind, intl, actionType)
      const tree = insertStepAt(graphDraft.tree, selection.location, selection.index, step)
      changeGraphDraft({ mode: 'visual', tree })
      setSelection({ kind: 'node', id: step.id })
    },
    [graphDraft, selection, changeGraphDraft, intl]
  )

  const updateSelectedStep = useCallback(
    (updater: (step: TreeStep) => TreeStep) => {
      if (graphDraft.mode !== 'visual' || selection?.kind !== 'node') return
      changeGraphDraft({
        mode: 'visual',
        tree: updateStepById(graphDraft.tree, selection.id, updater),
      })
    },
    [graphDraft, selection, changeGraphDraft]
  )

  /** Remove any step by id (the canvas card's hover delete button); clears
   *  the selection if the removed step was selected. */
  const removeStep = useCallback(
    (id: string) => {
      if (graphDraft.mode !== 'visual') return
      changeGraphDraft({ mode: 'visual', tree: removeStepById(graphDraft.tree, id) })
      setSelection((sel) => (sel?.kind === 'node' && sel.id === id ? null : sel))
    },
    [graphDraft, changeGraphDraft]
  )

  const triggerLabelText = triggerText(intl, triggerType)

  const stepIssues = useMemo(
    () =>
      graphDraft.mode === 'visual'
        ? collectStepIssues(graphDraft.tree, workflowClass)
        : new Map<string, MessageDescriptor>(),
    [graphDraft, workflowClass]
  )
  const issues = useMemo(() => draftIssues(graphDraft, workflowClass), [graphDraft, workflowClass])
  const outline = useMemo(
    () =>
      graphDraft.mode === 'visual'
        ? deriveOutline(intl, graphDraft.tree, triggerLabelText, stepIssues, labels)
        : [],
    [intl, graphDraft, triggerLabelText, stepIssues, labels]
  )

  const saving = updateMutation.isPending
  const save = useCallback(() => {
    const graph = draftToGraphJson(graphDraft)
    if (!graph.ok) {
      toast.error(intl.formatMessage(TOAST.invalid, { error: graph.error }))
      return
    }
    updateMutation.mutate(
      {
        id: workflow.id,
        name: name.trim() || workflow.name,
        class: workflowClass,
        // Sent only when actually edited (see the loadedTriggerType /
        // loadedTriggerSettings comment above); updateSchema already treats
        // both fields as optional, so omitting an untouched one leaves the
        // stored value alone instead of round-tripping it through validation.
        // The trigger picker only ever sets a TRIGGER_TYPES value, but the
        // state starts from the stored workflow.triggerType (WorkflowDTO
        // keeps it a plain string — an old row could in principle carry a
        // stale one). The server re-validates against triggerTypeSchema and
        // rejects a genuinely invalid value with a real error, so this cast
        // is a safe boundary, not a bypass.
        ...(triggerType !== loadedTriggerType ? { triggerType: triggerType as TriggerType } : {}),
        ...(!jsonEqual(triggerSettings, loadedTriggerSettings) ? { triggerSettings } : {}),
        graph: graph.value,
      },
      {
        onSuccess: () => setDirty(false),
        // A refusal that says why (a step the trigger can't run, a missing
        // permission) is shown as the server words it.
        onError: (err) =>
          toast.error(
            err instanceof Error && err.message
              ? intl.formatMessage(TOAST.invalid, { error: err.message })
              : intl.formatMessage(TOAST.failed)
          ),
      }
    )
  }, [
    intl,
    graphDraft,
    updateMutation,
    workflow.id,
    workflow.name,
    name,
    workflowClass,
    triggerType,
    loadedTriggerType,
    triggerSettings,
    loadedTriggerSettings,
  ])

  const canGoLive = issues.blocking === null && issues.count === 0
  const setLive = useCallback(() => {
    if (!canGoLive) {
      toast.error(issues.blocking ?? intl.formatMessage(TOAST.fixIssues, { count: issues.count }))
      return
    }
    // The issues gate above judged the local draft; only the saved graph goes
    // live, so unsaved edits must land first or the gate is judging the wrong
    // thing (and the user would publish something other than what they see).
    if (dirty) {
      toast.error(intl.formatMessage(TOAST.saveFirst))
      return
    }
    statusMutation.mutate(
      { id: workflow.id, status: 'live' },
      {
        onSuccess: () => setLocalStatus('live'),
        onError: () => toast.error(intl.formatMessage(TOAST.statusFailed)),
      }
    )
  }, [intl, canGoLive, dirty, issues.blocking, issues.count, statusMutation, workflow.id])

  const pause = useCallback(() => {
    statusMutation.mutate(
      { id: workflow.id, status: 'paused' },
      {
        onSuccess: () => setLocalStatus('paused'),
        onError: () => toast.error(intl.formatMessage(TOAST.statusFailed)),
      }
    )
  }, [intl, statusMutation, workflow.id])

  return {
    name,
    changeName,
    workflowClass,
    changeClass,
    triggerType,
    changeTriggerType,
    triggerSettings,
    changeTriggerSettings,
    triggerLabelText,
    graphDraft,
    changeGraphDraft,
    setEditorMode,
    toggleError,
    status,
    dirty,
    saving,
    save,
    canGoLive,
    setLive,
    pause,
    statusPending: statusMutation.isPending,
    selection,
    selectNode,
    selectInsertion,
    clearSelection,
    insertAtSelection,
    updateSelectedStep,
    removeStep,
    stepIssues,
    issues,
    outline,
    outlineCollapsed,
    toggleOutline: () => setOutlineCollapsed((c) => !c),
    historySheetOpen,
    openHistorySheet: () => setHistorySheetOpen(true),
    closeHistorySheet: () => setHistorySheetOpen(false),
    previewSheetOpen,
    openPreviewSheet: () => setPreviewSheetOpen(true),
    closePreviewSheet: () => setPreviewSheetOpen(false),
  }
}

export type WorkflowBuilderState = ReturnType<typeof useWorkflowBuilder>
