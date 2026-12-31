import { useState } from 'react'
import { useIntl } from 'react-intl'
import { ArrowDown, ArrowUp, ChevronRight, Plus, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useEntityLabels, useWorkflowEntities } from '../entities'
import { editorMessages as M } from '../editor-messages'
import { describeSplit, assignedTeam, type Split } from '../paths'
import { ConditionEditor } from './condition-editor'
import { BRANCH_EDITOR_MESSAGES as B, ACTION_EDITOR_MESSAGES as A } from './messages'
import { EntitySelect, movePathAdjacent, usePathRemovalConfirm } from './shared'
import {
  stepPaths,
  stepLabel,
  type BranchPath,
  type StepLocation,
  type TreeStep,
} from '../../workflow-graph'

export function BranchEditor({
  step,
  triggerType,
  pathKey,
  location,
  onChange,
  onSelect,
  onAddPath,
  onInsert,
}: {
  step: Split
  triggerType?: string
  pathKey?: string
  location: StepLocation
  onChange: (step: TreeStep) => void
  onSelect: (id: string, pathKey?: string) => void
  onAddPath: (step: Split, otherwise?: boolean) => void
  onInsert: (location: StepLocation, index: number) => void
}) {
  const intl = useIntl()
  const t = intl.formatMessage
  const labels = useEntityLabels()
  const { teams } = useWorkflowEntities()
  const info = describeSplit(intl, step, labels)
  const { paths } = step
  const index = paths.findIndex((p) => p.key === pathKey)
  const path = paths[index]
  const update = (next: BranchPath) => {
    onChange({ ...step, paths: paths.map((p, i) => (i === index ? next : p)) })
    if (next.key !== pathKey) onSelect(step.id, next.key)
  }
  const { requestRemove, confirmDialog } = usePathRemovalConfirm(
    paths,
    (key) => {
      onChange({ ...step, paths: paths.filter((p) => p.key !== key) })
      onSelect(step.id)
    },
    (p) => (p.otherwise ? t(M.otherwise) : p.key)
  )

  if (!path)
    return (
      <div className="space-y-3">
        <p className="text-xs text-muted-foreground">{info.hint}</p>
        <div className="divide-y rounded-lg border">
          {paths.map((p, i) => (
            <button
              key={p.key}
              type="button"
              className="flex min-h-11 w-full items-center gap-2 px-3 py-2 text-start text-[13px] hover:bg-muted"
              onClick={() => onSelect(step.id, p.key)}
            >
              <span className="text-muted-foreground">{i + 1}</span>
              <span className="min-w-0 flex-1 wrap-anywhere">{info.paths[i]}</span>
              <ChevronRight size={14} className="rtl:-scale-x-100" />
            </button>
          ))}
        </div>
        <Button variant="outline" size="sm" onClick={() => onAddPath(step)}>
          <Plus />
          {t(B.addPath)}
        </Button>
        {!paths.some((p) => p.otherwise) && (
          <Button variant="ghost" size="sm" onClick={() => onAddPath(step, true)}>
            <Plus />
            {t(M.addOtherwise)}
          </Button>
        )}
      </div>
    )

  const first = assignedTeam(path)
  const last = path.steps.at(-1)
  const terminal =
    last && (stepPaths(last) || (last.kind === 'action' && last.action.type === 'close'))
  const move = (by: -1 | 1) => onChange({ ...step, paths: movePathAdjacent(paths, index, by) })
  const addStep = () =>
    onInsert(
      { path: [...location.path, { branchId: step.id, pathKey: path.key }] },
      path.steps.length
    )

  return (
    <div className="wf-path-editor">
      {path.otherwise ? (
        <section>
          <strong>{t(M.otherwise)}</strong>
          <p className="text-muted-foreground">{t(M.fallbackHint)}</p>
        </section>
      ) : (
        <section>
          <ConditionEditor
            triggerType={triggerType}
            requireCondition
            subject={t(B.runsWhen)}
            condition={path.condition}
            onChange={(condition) => update({ ...path, condition })}
          />
        </section>
      )}
      <section>
        <small>{t(M.then)}</small>
        {first && (
          <>
            <Label className="text-xs">{t(M.teamLabel)}</Label>
            <EntitySelect
              label={t(M.teamLabel)}
              value={first.teamId}
              placeholder={t(A.chooseTeam)}
              items={teams}
              onChange={(teamId) =>
                update({
                  ...path,
                  steps: [
                    { id: first.id, kind: 'action', action: { type: 'assign_team', teamId } },
                    ...path.steps.slice(1),
                  ],
                })
              }
            />
          </>
        )}
        {path.steps.slice(first ? 1 : 0).map((node) => (
          <button
            key={node.id}
            type="button"
            className="wf-inline"
            onClick={() => onSelect(node.id)}
          >
            {stepLabel(intl, node, labels)} <ChevronRight size={15} className="rtl:-scale-x-100" />
          </button>
        ))}
        {!terminal && (
          <button type="button" className="wf-inline" onClick={addStep}>
            <Plus size={15} />
            {t({ id: 'automation.builder.addStep', defaultMessage: 'Add step' })}
          </button>
        )}
      </section>
      <section>
        <div className="flex flex-wrap items-center gap-1">
          <small className="me-auto">
            {t(M.position, { number: index + 1, count: paths.length })}
          </small>
          {!path.otherwise && (
            <>
              <Button
                variant="ghost"
                size="icon-sm"
                disabled={index === 0}
                aria-label={t(B.moveUp)}
                onClick={() => move(-1)}
              >
                <ArrowUp />
              </Button>
              <Button
                variant="ghost"
                size="icon-sm"
                disabled={index === paths.length - 1 || paths[index + 1]?.otherwise}
                aria-label={t(B.moveDown)}
                onClick={() => move(1)}
              >
                <ArrowDown />
              </Button>
            </>
          )}
        </div>
        {!path.otherwise && (
          <details>
            <summary className="cursor-pointer text-xs text-muted-foreground">
              {t(B.pathName)} · {path.key}
            </summary>
            <PathNameField
              key={path.key}
              value={path.key}
              siblingKeys={paths.filter((p) => p !== path).map((p) => p.key)}
              onRename={(key) => update({ ...path, key })}
            />
          </details>
        )}
        {first && (
          <button
            type="button"
            className="wf-inline text-muted-foreground"
            onClick={() => onSelect(first.id)}
          >
            {t(M.editAssignment)} <ChevronRight size={14} className="rtl:-scale-x-100" />
          </button>
        )}
        <button
          type="button"
          className="wf-inline text-muted-foreground hover:text-destructive"
          onClick={() => requestRemove(path)}
        >
          <Trash2 size={14} />
          {t(B.removePath)}
        </button>
      </section>
      {confirmDialog}
    </div>
  )
}

/** Path rename with local text state: commits on blur when non-empty + unique. */
function PathNameField({
  value,
  siblingKeys,
  onRename,
}: {
  value: string
  siblingKeys: string[]
  onRename: (key: string) => void
}) {
  const intl = useIntl()
  const [text, setText] = useState(value)
  const [error, setError] = useState<string | null>(null)

  const commit = () => {
    const next = text.trim()
    if (!next || next === value) {
      setText(value)
      setError(null)
      return
    }
    if (siblingKeys.includes(next)) {
      setError(intl.formatMessage(B.duplicateName))
      return
    }
    setError(null)
    onRename(next)
  }

  return (
    <div className="space-y-1">
      <Label className="text-xs">{intl.formatMessage(B.pathName)}</Label>
      <Input
        aria-label={intl.formatMessage(B.pathName)}
        value={text}
        onChange={(e) => {
          setText(e.target.value)
          setError(null)
        }}
        onBlur={commit}
        onKeyDown={(e) => e.key === 'Enter' && commit()}
        className="h-8 text-sm"
        maxLength={60}
      />
      {error && <p className="text-xs text-destructive">{error}</p>}
    </div>
  )
}
