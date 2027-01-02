import { lazy, Suspense, useState, useRef, useEffect } from 'react'
import { useBlocker } from '@tanstack/react-router'
import { CircleAlert, X, Check, Trash2 } from 'lucide-react'
import { Sheet, SheetContent, SheetTitle } from '@/components/ui/sheet'
import { ConfirmDialog } from '@/components/shared/confirm-dialog'
import { appendPath, describeSplit, type Split } from './paths'
import { SamplePanel } from './sample-panel'
import { type SampleResult, type Target } from './sample'
import { editorMessages as M } from './editor-messages'
import { WORKFLOW_CLASS_MESSAGES, findStepById } from '../workflow-graph'
import { useIntl } from 'react-intl'
import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { workflowDetailQuery } from '@/lib/client/queries/workflows'
import type { WorkflowDTO } from '@/lib/server/functions/workflows'
import { WorkflowEntitiesProvider, useEntityLabels } from './entities'
import { WorkflowBuilderTopBar, SaveState } from './top-bar'
import { WorkflowBuilderCanvas } from './canvas'
import { JsonPanel } from './json-panel'
import { InspectorPanel } from './inspector/inspector-panel'
import { routingMessages as R } from './routing-messages'
import { useWorkflowBuilder } from './use-workflow-builder'
import { VersionHistorySheet } from './version-history-sheet'
import type { FrequencyCap, GraphCondition, SendWindow } from '../workflow-graph'

const WorkflowRunsSheet = lazy(() =>
  import('../workflow-runs-sheet').then((m) => ({ default: m.WorkflowRunsSheet }))
)

export function WorkflowBuilder({ workflowId }: { workflowId: string }) {
  const intl = useIntl()
  const {
    data: workflow,
    isLoading,
    isFetching,
    isError,
  } = useQuery(workflowDetailQuery(workflowId))

  if (isLoading) {
    return (
      <div className="flex h-full items-center justify-center">
        <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
      </div>
    )
  }

  if (!workflow) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 text-center">
        <p className="text-sm text-muted-foreground">
          {intl.formatMessage({
            id: 'admin.automation.builder.missing',
            defaultMessage: 'This workflow doesn’t exist anymore.',
          })}
        </p>
        <Button variant="outline" size="sm" asChild>
          <Link to="/admin/settings/workflows">
            {intl.formatMessage({
              id: 'admin.automation.builder.topBar.backToWorkflows',
              defaultMessage: 'Back to workflows',
            })}
          </Link>
        </Button>
      </div>
    )
  }

  return (
    <WorkflowEntitiesProvider
      missingAssignmentIds={isFetching || isError ? undefined : workflow.missingAssignmentIds}
    >
      <WorkflowBuilderShell key={workflow.id} workflow={workflow} />
    </WorkflowEntitiesProvider>
  )
}

function WorkflowBuilderShell({ workflow }: { workflow: WorkflowDTO }) {
  const b = useWorkflowBuilder(workflow)
  const intl = useIntl()
  const t = intl.formatMessage
  const root = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState<number>()
  const mobile = width !== undefined && width < 760
  const [test, setTest] = useState<{ target?: Target } | null>(null)
  const [result, setResult] = useState<SampleResult | null>(null)
  const [runsOpen, setRunsOpen] = useState(false)
  const [showIssue, setShowIssue] = useState(false)
  const { tree, selection } = b
  const inspector = !!tree && (!!selection || !!test)
  const blocker = useBlocker({
    shouldBlockFn: ({ current, next }) => b.dirty && current.pathname !== next.pathname,
    enableBeforeUnload: b.dirty,
    withResolver: true,
  })
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setWidth(entry.contentRect.width)
    })
    if (root.current) observer.observe(root.current)
    return () => observer.disconnect()
  }, [])
  const endTest = () => {
    setTest(null)
    setResult(null)
  }
  const close = () => {
    endTest()
    b.clearSelection()
  }
  const select = (id: string, key?: string) => {
    endTest()
    b.selectNode(id, key)
  }
  const addPath = (split: Split, otherwise = false) => {
    if (otherwise && split.paths.some((p) => p.otherwise)) return
    const { next, key } = appendPath(split, intl, otherwise, tree ?? undefined)
    b.updateStep(split.id, () => next)
    select(split.id, key)
  }
  const startTest = (target?: Target) => {
    b.clearSelection()
    setResult(null)
    setTest({ target })
  }
  const issue = b.issues.firstId && b.stepIssues.get(b.issues.firstId)
  const labels = useEntityLabels()
  const hop =
    tree && b.issues.firstId
      ? findStepById(tree, b.issues.firstId)?.location.path.at(-1)
      : undefined
  const parent = tree && hop && findStepById(tree, hop.branchId)?.step
  const issuePath =
    parent?.kind === 'branch' &&
    describeSplit(intl, parent, labels).paths[parent.paths.findIndex((p) => p.key === hop?.pathKey)]
  const fix = () => {
    endTest()
    setShowIssue(true)
    b.jumpToIssue()
  }
  const selected =
    tree && selection?.kind === 'node' ? findStepById(tree, selection.id)?.step : undefined
  const target =
    selection?.kind === 'node' && selection.pathKey
      ? { id: selection.id, key: selection.pathKey }
      : undefined
  const inspectorContent = tree && (
    <>
      {!mobile && (
        <button type="button" className="wf-close" onClick={close} aria-label={t(M.close)}>
          <X size={16} />
        </button>
      )}
      {test ? (
        <SamplePanel
          builder={b}
          tree={tree}
          target={test.target}
          onResult={setResult}
          onSelect={select}
        />
      ) : (
        <>
          <InspectorPanel
            officeTimezone={b.officeTimezone}
            key={
              selection?.kind === 'node'
                ? JSON.stringify([selection.id, selection.pathKey])
                : 'insert'
            }
            mode="visual"
            tree={tree}
            selection={selection}
            stepIssues={b.stepIssues}
            triggerType={b.triggerType}
            onChangeTriggerType={b.changeTriggerType}
            triggerSettings={b.triggerSettings}
            onChangeTriggerSettings={b.changeTriggerSettings}
            workflowClass={b.workflowClass}
            onChangeClass={b.changeClass}
            onInsert={b.insertAtSelection}
            onUpdateStep={b.updateSelectedStep}
            onSelect={select}
            onSelectInsertion={b.selectInsertion}
            onAddPath={addPath}
          />
          <div className="wf-inspector-foot">
            {selected && !('paths' in selected) && (
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={t({
                  id: 'admin.automation.workflows.delete',
                  defaultMessage: 'Delete',
                })}
                onClick={() => b.removeStep(selected.id)}
              >
                <Trash2 />
              </Button>
            )}
            <SaveState builder={b} />
            {target ? (
              <div className="ms-auto grid justify-items-end gap-1">
                <Button size="sm" variant="outline" onClick={() => startTest(target)}>
                  {t(M.testPath)}
                </Button>
                <small>{t(M.noSend)}</small>
              </div>
            ) : (
              <Button className="ms-auto" variant="outline" size="sm" onClick={close}>
                {t(M.close)}
              </Button>
            )}
          </div>
        </>
      )}
    </>
  )
  return (
    <div
      ref={root}
      className="wf-editor"
      onKeyDown={(event) => {
        if (
          event.key === 'Escape' &&
          !event.defaultPrevented &&
          !mobile &&
          inspector &&
          !event.currentTarget.querySelector(
            '[aria-expanded="true"]:is([role="combobox"], [data-slot="popover-trigger"])'
          )
        )
          close()
      }}
    >
      <WorkflowBuilderTopBar
        builder={b}
        compact={width !== undefined && width < 810}
        testing={!!test}
        onTest={() => (test ? close() : startTest())}
        onFix={fix}
        onViewRuns={() => setRunsOpen(true)}
      />
      {showIssue && !b.canGoLive && !b.checkingRecipients && (
        <button type="button" className="wf-issue" onClick={fix}>
          <CircleAlert size={16} />
          <span>
            {issuePath && !b.issues.blocking && <>{issuePath} · </>}
            {b.recipientError
              ? t(R.addressesError)
              : b.issues.blocking || (issue ? t(issue) : b.empty ? t(M.noSteps) : t(M.resolve))}
          </span>
          <strong>{t(M.fix)}</strong>
        </button>
      )}
      {runsOpen && (
        <Suspense fallback={null}>
          <WorkflowRunsSheet
            workflowId={workflow.id}
            workflowName={workflow.name}
            open
            onOpenChange={setRunsOpen}
          />
        </Suspense>
      )}
      <VersionHistorySheet
        workflowId={workflow.id}
        revision={b.revision}
        open={b.historySheetOpen}
        onOpenChange={b.setHistorySheetOpen}
        dirty={b.dirty || b.busy}
        onRestore={(row) => {
          endTest()
          b.onRestore(row)
        }}
      />
      <div className="wf-workspace">
        {tree ? (
          <WorkflowBuilderCanvas
            tree={tree}
            triggerLabel={b.triggerLabelText}
            triggerChannels={b.triggerSettings.channels}
            triggerFrequencyCap={b.triggerSettings.frequencyCap as FrequencyCap | undefined}
            triggerAudience={b.triggerSettings.audience as GraphCondition | undefined}
            triggerSendWindow={b.triggerSettings.sendWindow as SendWindow | undefined}
            selection={selection}
            stepIssues={b.stepIssues}
            trace={result?.trace}
            onSelectNode={select}
            onSelectInsertion={(location, index) => {
              endTest()
              b.selectInsertion(location, index)
            }}
            onRemoveStep={(id) => {
              endTest()
              b.removeStep(id)
            }}
            onAddPath={addPath}
            onOpenInspector={!inspector ? () => select(tree.triggerId) : undefined}
            footer={
              <div className="wf-canvas-foot">
                <button type="button" onClick={() => select(tree.triggerId)}>
                  <span className="wf-dot" />
                  {t(WORKFLOW_CLASS_MESSAGES[b.workflowClass].label)}
                </button>
                {!inspector && (
                  <span className="flex items-center gap-1">
                    {!b.dirty && <Check size={14} />}
                    <SaveState builder={b} />
                  </span>
                )}
              </div>
            }
          />
        ) : (
          b.graphDraft.mode === 'json' && (
            <div className="flex min-w-0 flex-1 flex-col">
              <JsonPanel
                draft={b.graphDraft}
                onChange={b.changeGraphDraft}
                error={b.toggleError || b.issues.blocking}
              />
              <div className="flex justify-end border-t p-3">
                <SaveState builder={b} />
              </div>
            </div>
          )
        )}
        {inspector &&
          (mobile ? (
            <Sheet
              open
              onOpenChange={(open) => {
                if (!open) close()
              }}
            >
              <SheetContent className="wf-panel wf-sheet">
                <SheetTitle className="sr-only">
                  {test ? t(M.testWorkflow) : t(M.inspector)}
                </SheetTitle>
                {inspectorContent}
              </SheetContent>
            </Sheet>
          ) : (
            <aside className="wf-panel" aria-label={t(M.inspector)}>
              {inspectorContent}
            </aside>
          ))}
      </div>
      <ConfirmDialog
        open={blocker.status === 'blocked'}
        onOpenChange={(open) => {
          if (!open && blocker.status === 'blocked') blocker.reset()
        }}
        title={t(M.leave)}
        description={t(M.unsavedHint)}
        confirmLabel={t(M.discard)}
        variant="destructive"
        onConfirm={() => {
          if (blocker.status === 'blocked') blocker.proceed()
        }}
      />
    </div>
  )
}
