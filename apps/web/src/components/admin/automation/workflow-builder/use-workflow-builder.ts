import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  isStatusTriggerType,
  type AuthorableTriggerType,
} from '@/lib/shared/workflow-trigger-types'
import { useQuery } from '@tanstack/react-query'
import { workflowRecipientsQuery } from '@/lib/client/queries/channel-accounts'
import { useIntl, type MessageDescriptor } from 'react-intl'
import { toast } from 'sonner'
import { toastError } from '@/lib/client/error-notice'
import { isRevisionConflict } from '@/lib/client/autosave'
import type { WorkflowDTO } from '@/lib/server/functions/workflows'
import { useUpdateWorkflow, useSetWorkflowStatus } from '@/lib/client/mutations/workflows'
import { useEntityLabels, useWorkflowEntities } from './entities'
import type { BuilderSelection } from './types'
import { BUILDER_TOAST_MESSAGES as TOAST } from './builder-messages'
import {
  collectStepIssues,
  needsRecipients,
  referencesRecipient,
  recipientIssue,
  createStep,
  draftIssues,
  draftToGraphJson,
  deriveOutline,
  graphToTree,
  hasWorkflowActions,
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
  isTimedField,
  triggerText,
  updateStepById,
  type ActionType,
  type GraphDraft,
  type StepLocation,
  type TreeStep,
  findStepById,
  pathNeedsSetup,
  ROOT_LOCATION,
  type GraphCondition,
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

interface Draft {
  name: string
  workflowClass: WorkflowClassValue
  triggerType: string
  triggerSettings: TriggerSettingsDraft
  graphDraft: GraphDraft
}

function loadDraft(row: WorkflowDTO): Draft {
  return {
    name: row.name,
    workflowClass: row.class,
    triggerType: row.triggerType,
    triggerSettings: toTriggerSettingsDraft(row.triggerSettings),
    graphDraft: initialGraphDraft(row.graph),
  }
}

/** Only brand new workflows opt in. A pre-existing class is an explicit
 * routing decision and must survive opening, editing and saving the graph. */
function applyAutomaticClass(draft: Draft): Draft {
  if (isStatusTriggerType(draft.triggerType)) return { ...draft, workflowClass: 'background' }
  if (draft.triggerSettings.automaticClass !== true) return draft
  const graph =
    draft.graphDraft.mode === 'visual'
      ? { ok: true as const, value: treeToGraph(draft.graphDraft.tree) }
      : parseWorkflowGraphText(draft.graphDraft.text)
  if (!graph.ok) return draft
  const sends = graph.value.nodes.some(
    (node) => !['trigger', 'condition', 'wait', 'branch', 'action'].includes(node.type)
  )
  return { ...draft, workflowClass: sends ? 'customer_facing' : 'background' }
}

// A view change is not an edit. Compare the actual graph when switching
// between visual and JSON so opening developer tools never creates a version.
function sameGraph(a: GraphDraft, b: GraphDraft) {
  if (a === b) return true
  if (a.mode === b.mode) return jsonEqual(a, b)
  const left = draftToGraphJson(a)
  const right = draftToGraphJson(b)
  return left.ok && right.ok && jsonEqual(left.value, right.value)
}

export function useWorkflowBuilder(workflow: WorkflowDTO) {
  const intl = useIntl()
  const labels = useEntityLabels()
  const { ticketFields } = useWorkflowEntities()
  const updateMutation = useUpdateWorkflow()
  const statusMutation = useSetWorkflowStatus()
  const [initial] = useState(() => loadDraft(workflow))
  const [saved, setSaved] = useState(initial)
  const [revision, setRevision] = useState({
    status: workflow.status,
    updatedAt: workflow.updatedAt,
  })
  const [state, setState] = useState<{ past: Draft[]; present: Draft; future: Draft[] }>({
    past: [],
    present: initial,
    future: [],
  })
  const { present: draft } = state
  const { name, workflowClass, triggerType, triggerSettings, graphDraft } = draft
  const [selection, setSelection] = useState<BuilderSelection>(() =>
    graphDraft.mode === 'visual' && !graphDraft.tree.steps.length
      ? { kind: 'node', id: graphDraft.tree.triggerId }
      : null
  )
  const [historySheetOpen, setHistorySheetOpen] = useState(false)
  const [toggleError, setToggleError] = useState<string | null>(null)
  const [saveFailed, setSaveFailed] = useState(false)
  const locked = useRef(false)
  const status = revision.status
  const graphChanged = !sameGraph(saved.graphDraft, graphDraft)
  const settingsChanged = !jsonEqual(saved.triggerSettings, triggerSettings)
  const dirty =
    graphChanged ||
    settingsChanged ||
    saved.name !== name ||
    saved.triggerType !== triggerType ||
    saved.workflowClass !== workflowClass

  const edit = useCallback((change: Partial<Draft>) => {
    setToggleError(null)
    setSaveFailed(false)
    setState((s) => {
      const next = applyAutomaticClass({ ...s.present, ...change })
      return jsonEqual(s.present, next)
        ? s
        : { past: [...s.past.slice(-49), s.present], present: next, future: [] }
    })
  }, [])
  function travel(direction: 'undo' | 'redo') {
    setSelection(null)
    setToggleError(null)
    setSaveFailed(false)
    setState((s) => {
      const undo = direction === 'undo'
      const from = undo ? s.past : s.future
      const present = from.at(-1)
      if (!present) return s
      return {
        past: undo ? from.slice(0, -1) : [...s.past, s.present],
        present,
        future: undo ? [...s.future, s.present] : from.slice(0, -1),
      }
    })
  }

  function setEditorMode(mode: GraphDraft['mode']) {
    if (mode === graphDraft.mode) return
    setSelection(null)
    setToggleError(null)
    let next: GraphDraft
    if (graphDraft.mode === 'visual') {
      next = { mode: 'json', text: JSON.stringify(treeToGraph(graphDraft.tree), null, 2) }
    } else {
      const parsed = parseWorkflowGraphText(graphDraft.text)
      if (!parsed.ok) return setToggleError(parsed.error)
      const tree = graphToTree(parsed.value)
      if (!tree.ok) return setToggleError(tree.error)
      next = { mode: 'visual', tree: tree.value }
    }
    setState((s) => ({ ...s, present: { ...s.present, graphDraft: next } }))
  }

  const tree = graphDraft.mode === 'visual' ? graphDraft.tree : null
  const selectNode = useCallback(
    (id: string, pathKey?: string) => setSelection({ kind: 'node', id, pathKey }),
    []
  )
  const selectInsertion = useCallback(
    (location: StepLocation, index: number) => setSelection({ kind: 'insert', location, index }),
    []
  )
  const clearSelection = useCallback(() => setSelection(null), [])
  function insertAtSelection(kind: TreeStep['kind'], actionType?: ActionType) {
    if (!tree || selection?.kind !== 'insert') return
    const step = createStep(tree, kind, intl, actionType)
    edit({
      graphDraft: {
        mode: 'visual',
        tree: insertStepAt(tree, selection.location, selection.index, step),
      },
    })
    selectNode(step.id, step.kind === 'branch' ? step.paths[0]?.key : undefined)
  }
  function updateStep(id: string, updater: (step: TreeStep) => TreeStep) {
    if (!tree) return
    edit({ graphDraft: { mode: 'visual', tree: updateStepById(tree, id, updater) } })
  }
  function removeStep(id: string) {
    if (!tree) return
    edit({ graphDraft: { mode: 'visual', tree: removeStepById(tree, id) } })
    clearSelection()
  }

  const triggerLabelText = triggerText(
    intl,
    triggerType,
    triggerSettings,
    labels.ticketFields,
    isTimedField(ticketFields, triggerSettings.dateField)
  )
  const audience = triggerSettings.audience as GraphCondition | undefined
  const needsMail = useMemo(
    () => referencesRecipient(audience) || (!!tree && needsRecipients(tree.steps)),
    [tree, audience]
  )
  const recipients = useQuery({ ...workflowRecipientsQuery(), enabled: needsMail })
  const addresses = useMemo(
    () => recipients.data && new Set(recipients.data.map((row) => row.address)),
    [recipients.data]
  )
  const missingDate = triggerType === 'date.reached' && !triggerSettings.dateField
  const stepIssues = useMemo(
    () =>
      tree
        ? collectStepIssues(tree, workflowClass, { audience, addresses, missingDate })
        : new Map<string, MessageDescriptor>(),
    [tree, workflowClass, audience, addresses, missingDate]
  )
  const issues = useMemo(
    () => draftIssues(graphDraft, workflowClass, { audience, addresses, missingDate }),
    [graphDraft, workflowClass, audience, addresses, missingDate]
  )
  const outline = useMemo(
    () => (tree ? deriveOutline(intl, tree, triggerLabelText, stepIssues, labels) : []),
    [intl, tree, triggerLabelText, stepIssues, labels]
  )
  const empty = tree ? !hasWorkflowActions(tree.steps) : false
  const complete = !issues.blocking && issues.count === 0 && !empty
  const checkingRecipients = complete && needsMail && recipients.isPending
  const canGoLive = complete && (!needsMail || !!recipients.data)
  function jumpToIssue() {
    if (!tree) {
      setEditorMode('visual')
      return
    }
    if (issues.firstId === 'trigger-audience') return selectNode(tree.triggerId)
    if (empty && !issues.firstId) {
      const last = tree.steps.at(-1)
      if (last?.kind === 'branch') return selectNode(last.id, last.paths[0]?.key)
      return selectInsertion(ROOT_LOCATION, tree.steps.length)
    }
    if (!issues.firstId) return
    const found = findStepById(tree, issues.firstId)
    // The path editor already contains its leading team picker.
    const hop = found?.location.path.at(-1)
    if (hop && found?.step.kind === 'action' && found.step.action.type === 'assign_team') {
      const parent = findStepById(tree, hop.branchId)?.step
      const path = parent?.kind === 'branch' && parent.paths.find((p) => p.key === hop.pathKey)
      if (path && path.steps[0]?.id === found.step.id) return selectNode(hop.branchId, hop.pathKey)
    }
    const branch = found?.step
    selectNode(
      issues.firstId,
      branch?.kind === 'branch'
        ? branch.paths.find(
            (p, i, paths) => pathNeedsSetup(p, i, paths) || recipientIssue(p, i, paths, addresses)
          )?.key
        : undefined
    )
  }

  const busy = updateMutation.isPending || statusMutation.isPending
  function showFailure(error: unknown, fallback: MessageDescriptor) {
    if (isRevisionConflict(error)) {
      toast.error(
        intl.formatMessage({
          id: 'automation.agent.save.conflict',
          defaultMessage:
            'These settings changed in another session. Reload the latest settings to keep editing.',
        })
      )
      return
    }
    toastError(error, intl.formatMessage(fallback))
  }

  function changeStatus(next: WorkflowStatusValue, expected = revision) {
    if (locked.current) return
    locked.current = true
    statusMutation.mutate(
      { id: workflow.id, status: next, revision: expected },
      {
        onSuccess: (row) => setRevision({ updatedAt: row.updatedAt, status: row.status }),
        onError: (err) => showFailure(err, TOAST.statusFailed),
        onSettled: () => {
          locked.current = false
        },
      }
    )
  }

  function save(publish = false, automatic = false) {
    if (locked.current || (status === 'live' && !publish)) return
    const graph = draftToGraphJson(graphDraft)
    if (!graph.ok) {
      if (!automatic) toast.error(intl.formatMessage(TOAST.invalid, { error: graph.error }))
      return
    }
    if (publish && !canGoLive) return jumpToIssue()
    if (!dirty) {
      if (publish && status !== 'live') changeStatus('live')
      return
    }
    locked.current = true
    // Untouched legacy settings or a retired trigger can fail present-day
    // validation. A rename must not rewrite those values or a raw graph.
    updateMutation.mutate(
      {
        id: workflow.id,
        revision,
        name: name.trim() || saved.name,
        class: workflowClass,
        ...(triggerType !== saved.triggerType
          ? { triggerType: triggerType as AuthorableTriggerType }
          : {}),
        ...(settingsChanged ? { triggerSettings } : {}),
        ...(graphChanged ? { graph: graph.value } : {}),
      },
      {
        onSuccess: (row) => {
          locked.current = false
          const next = { status: row.status, updatedAt: row.updatedAt }
          setRevision(next)
          setSaveFailed(false)
          // Mark exactly the submitted snapshot as saved. Typing while the
          // request is in flight leaves a different, still dirty draft.
          setSaved(draft)
          if (publish && row.status !== 'live') changeStatus('live', next)
        },
        onError: (err) => {
          locked.current = false
          setSaveFailed(true)
          showFailure(err, TOAST.failed)
        },
      }
    )
  }

  // A live row IS the runtime graph. Only drafts and paused rows autosave.
  // JSON may be syntactically valid halfway through a paste, so save explicitly.
  const canSave = useMemo(() => draftToGraphJson(graphDraft).ok, [graphDraft])
  const autoSave =
    status !== 'live' && dirty && !busy && !saveFailed && graphDraft.mode === 'visual' && canSave
  const currentSave = useRef(save)
  useEffect(() => {
    currentSave.current = save
  })
  useEffect(() => {
    if (!autoSave) return
    const timer = setTimeout(() => currentSave.current(false, true), 1000)
    return () => clearTimeout(timer)
  }, [autoSave, draft])
  return {
    ...draft,
    tree,
    selection,
    selectNode,
    selectInsertion,
    clearSelection,
    insertAtSelection,
    updateStep,
    removeStep,
    updateSelectedStep: (updater: (step: TreeStep) => TreeStep) => {
      if (selection?.kind === 'node') updateStep(selection.id, updater)
    },
    changeName: (value: string) => edit({ name: value.trim() || saved.name }),
    changeClass: (value: WorkflowClassValue) =>
      edit({
        workflowClass: value,
        triggerSettings: { ...triggerSettings, automaticClass: false },
      }),
    changeTriggerType: (value: string) => edit({ triggerType: value }),
    changeTriggerSettings: (value: TriggerSettingsDraft) => edit({ triggerSettings: value }),
    changeGraphDraft: (value: GraphDraft) => edit({ graphDraft: value }),
    setEditorMode,
    toggleError,
    triggerLabelText,
    canUndo: !!state.past.length,
    canRedo: !!state.future.length,
    undo: () => travel('undo'),
    redo: () => travel('redo'),
    status,
    revision,
    dirty,
    saving: updateMutation.isPending,
    busy,
    canSave,
    save: () => save(),
    saveFailed,
    canGoLive,
    setLive: () => save(true),
    pause: () => changeStatus('paused'),
    stepIssues,
    recipients: recipients.data,
    officeTimezone: workflow.officeTimezone,
    checkingRecipients,
    recipientError: needsMail && recipients.isError,
    issues,
    outline,
    empty,
    jumpToIssue,
    onRestore: (row: WorkflowDTO) => {
      const restored = loadDraft(row)
      setSaved(restored)
      setState({ past: [], present: restored, future: [] })
      setRevision({ status: row.status, updatedAt: row.updatedAt })
      setSaveFailed(false)
      setToggleError(null)
      clearSelection()
    },
    historySheetOpen,
    setHistorySheetOpen,
  }
}

export type WorkflowBuilderState = ReturnType<typeof useWorkflowBuilder>
