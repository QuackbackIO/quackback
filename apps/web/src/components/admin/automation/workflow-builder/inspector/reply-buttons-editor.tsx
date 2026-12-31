/**
 * The `reply_buttons` block editor: the prompt body, a reorderable button
 * list (2–8 soft-capped per the design brief's "realistic ranges" — a
 * warning past 8, never a hard block since the schema itself only requires
 * >= 1), and the per-block "let customer type" toggle (allowTyping) —
 * everything the widget's button stack needs to render. Each button IS a
 * path declaration (its `key` spawns a labeled outgoing edge, the same
 * mechanics a branch path uses — see workflow-graph.ts's stepPaths), so
 * renaming a button's label never touches its key/routing.
 */
import { useIntl, type MessageDescriptor } from 'react-intl'
import { BLOCK_EDITOR_MESSAGES as M } from './block-messages'
import { useId } from 'react'
import { ChevronDownIcon, ChevronUpIcon, PlusIcon } from '@heroicons/react/24/outline'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { SettingRow } from '@/components/admin/settings/setting-row'
import { BlockBodyField } from './block-body-field'
import { Field, movePathAdjacent, usePathRemovalConfirm } from './shared'
import type { KeyedPath, TreeStep } from '../../workflow-graph'

const BUTTON_SOFT_CAP = 8

function freshButtonKey(paths: KeyedPath[]): string {
  const used = new Set(paths.map((p) => p.key))
  let n = paths.length + 1
  while (used.has(`option_${n}`)) n++
  return `option_${n}`
}

export function ReplyButtonsEditor({
  step,
  onChange,
}: {
  step: Extract<TreeStep, { kind: 'reply_buttons' }>
  onChange: (step: TreeStep) => void
}) {
  const intl = useIntl()
  const t = (message: MessageDescriptor) => intl.formatMessage(message)
  const typingId = useId()
  const updatePath = (i: number, path: KeyedPath) =>
    onChange({ ...step, paths: step.paths.map((p, j) => (j === i ? path : p)) })
  const removePath = (key: string) =>
    onChange({ ...step, paths: step.paths.filter((p) => p.key !== key) })
  const { requestRemove, confirmDialog } = usePathRemovalConfirm(
    step.paths,
    removePath,
    (p) => p.label
  )
  const movePath = (i: number, dir: -1 | 1) => {
    const next = movePathAdjacent(step.paths, i, dir)
    if (next !== step.paths) onChange({ ...step, paths: next })
  }
  const addButton = () => {
    const key = freshButtonKey(step.paths)
    onChange({
      ...step,
      paths: [...step.paths, { key, label: `Option ${step.paths.length + 1}`, steps: [] }],
    })
  }

  return (
    <div className="space-y-3">
      <BlockBodyField
        label={t(M.prompt)}
        body={step.body}
        onChange={(body) => onChange({ ...step, body })}
        placeholder={t(M.howCanWeHelp)}
      />

      <Field label={t(M.buttons)}>
        <div className="space-y-1.5">
          {step.paths.map((path, i) => {
            return (
              <div key={path.key} className="flex items-center gap-1.5 rounded-md border p-1.5">
                <div className="flex flex-col">
                  <button
                    type="button"
                    aria-label={t(M.moveButtonUp)}
                    disabled={i === 0}
                    onClick={() => movePath(i, -1)}
                    className="text-muted-foreground hover:text-foreground disabled:opacity-30"
                  >
                    <ChevronUpIcon className="size-3.5" />
                  </button>
                  <button
                    type="button"
                    aria-label={t(M.moveButtonDown)}
                    disabled={i === step.paths.length - 1}
                    onClick={() => movePath(i, 1)}
                    className="text-muted-foreground hover:text-foreground disabled:opacity-30"
                  >
                    <ChevronDownIcon className="size-3.5" />
                  </button>
                </div>
                <Input
                  value={path.label}
                  onChange={(e) => updatePath(i, { ...path, label: e.target.value })}
                  maxLength={80}
                  className="h-8 flex-1 text-sm"
                />
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-7 px-2 text-xs text-destructive hover:text-destructive"
                  onClick={() => requestRemove(path)}
                >
                  {t(M.remove)}
                </Button>
              </div>
            )
          })}
        </div>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-7 px-2 text-xs"
          onClick={addButton}
        >
          <PlusIcon className="size-3.5" /> {t(M.addButton)}
        </Button>
        {step.paths.length > BUTTON_SOFT_CAP && (
          <p className="text-xs text-warning">
            {intl.formatMessage(M.tooManyButtons, { count: step.paths.length })}
          </p>
        )}
      </Field>

      <SettingRow
        label={t(M.letType)}
        description={t(M.letTypeButton)}
        htmlFor={typingId}
        className="py-2"
        control={
          <Switch
            id={typingId}
            aria-label={t(M.letType)}
            checked={step.allowTyping}
            onCheckedChange={(allowTyping) => onChange({ ...step, allowTyping })}
          />
        }
      />

      {confirmDialog}
    </div>
  )
}
