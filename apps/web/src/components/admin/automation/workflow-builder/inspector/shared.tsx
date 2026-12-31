/** Small shared bits for the inspector's step editors: a labeled field
 *  wrapper, an id/name entity select, a clamped-int number input, and the
 *  amount+unit duration input, all lifted from the old popover editors
 *  verbatim (ClampedIntInput is new; see its own doc comment). */
import { useIntl } from 'react-intl'
import { useState } from 'react'
import { arrayMove } from '@dnd-kit/sortable'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import {
  countSteps,
  isNeedsSetupRef,
  WAIT_UNITS,
  WAIT_UNIT_NAME_MESSAGES,
  secondsToWaitParts,
  type TreeStep,
  type WaitUnit,
} from '../../workflow-graph'
import type { EntityOption } from '../entities'
import { ConfirmDeleteDialog } from '../step-visuals'
import type { TriggerSettingsDraft } from '../use-workflow-builder'

export function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="space-y-1">
      <Label className="text-xs">{label}</Label>
      {children}
    </div>
  )
}

export function EntitySelect({
  value,
  label,
  placeholder,
  items,
  onChange,
}: {
  value: string
  label?: string
  placeholder: string
  items: EntityOption[]
  onChange: (id: string) => void
}) {
  // A template's needs-setup placeholder reads as "nothing chosen yet" so the
  // trigger shows the placeholder text instead of rendering blank.
  const selected = isNeedsSetupRef(value) ? '' : value
  return (
    <Select value={selected} onValueChange={onChange}>
      <SelectTrigger size="sm" aria-label={label ?? placeholder} className="w-full">
        <SelectValue placeholder={placeholder} />
      </SelectTrigger>
      <SelectContent>
        {items.map((item) => (
          <SelectItem key={item.id} value={item.id}>
            {item.name}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

/**
 * A number input for a bounded integer that clamps on commit, not on every
 * keystroke. Clamping on keystroke fights the user two ways: clearing the
 * field snaps straight to the min (then typing "5" reads as "5" appended to
 * that min, e.g. "15"), and overshooting mid-type clamps to the max before
 * they finish typing the intended value. Instead, the field free-types while
 * focused (any raw string, including empty or out-of-range) and only clamps
 * to `[min, max]` on blur or Enter, at which point `onCommit` fires with the
 * clamped result and the field's display catches up to it.
 *
 * Shared by the trigger inspector's frequency-cap days/count inputs
 * (trigger-editor.tsx) and DurationInput below, which previously each wrote
 * their own near-identical clamp expression.
 */
export function ClampedIntInput({
  value,
  min,
  max,
  onCommit,
  className,
}: {
  value: number
  min: number
  max: number
  onCommit: (value: number) => void
  className?: string
}) {
  // null = not mid-edit; the field shows `value`. A non-null string is the
  // in-progress, not-yet-clamped keystroke state.
  const [draft, setDraft] = useState<string | null>(null)

  const commit = () => {
    if (draft === null) return
    const parsed = Math.round(Number(draft))
    const clamped = Number.isFinite(parsed) ? Math.min(max, Math.max(min, parsed)) : min
    setDraft(null)
    if (clamped !== value) onCommit(clamped)
  }

  return (
    <Input
      type="number"
      min={min}
      max={max === Infinity ? undefined : max}
      value={draft ?? String(value)}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') e.currentTarget.blur()
      }}
      className={className}
    />
  )
}

/**
 * Write helper for a `triggerSettings` key whose "unconfigured" value is a
 * specific no-op (frequencyCap's 'unlimited', sendWindow's 'any', audience's
 * `{}`) rather than simply "absent" — an absent key and a stored no-op must
 * read identically at dispatch (see dispatcher.guards.ts's readFrequencyCap),
 * so writing the no-op value drops the key entirely instead of storing it.
 * `isNoop` is the caller's own test of `next` (it already knows: `type ===
 * 'unlimited'`, `next === 'any'`, `Object.keys(next).length === 0`) — this
 * only owns the shared drop-or-merge mechanics, previously hand-rolled three
 * times in trigger-editor.tsx (frequencyCap/sendWindow/audience).
 */
export function setDroppableSetting(
  triggerSettings: TriggerSettingsDraft,
  onChangeTriggerSettings: (v: TriggerSettingsDraft) => void,
  key: string,
  next: unknown,
  isNoop: boolean
): void {
  if (isNoop) {
    const { [key]: _drop, ...rest } = triggerSettings
    onChangeTriggerSettings(rest as TriggerSettingsDraft)
    return
  }
  onChangeTriggerSettings({ ...triggerSettings, [key]: next })
}

/**
 * A labeled "<prefix> [N] <suffix>" minutes input — the trigger inspector's
 * Silence-threshold (conversation.customer_unresponsive/teammate_unresponsive)
 * and Lead-time (sla.approaching_breach) fields were structurally identical
 * (a Field wrapping a ClampedIntInput between two short strings, min always
 * 1), differing only in label/prefix/suffix/max/value/onCommit — collapsed
 * into this one component.
 */
export function MinutesField({
  label,
  prefix,
  suffix,
  value,
  max,
  onCommit,
}: {
  label: string
  prefix: string
  suffix: string
  value: number
  max: number
  onCommit: (value: number) => void
}) {
  return (
    <Field label={label}>
      <div className="flex items-center gap-1.5">
        <span className="text-xs text-muted-foreground">{prefix}</span>
        <ClampedIntInput
          value={value}
          min={1}
          max={max}
          onCommit={onCommit}
          className="h-8 w-20 text-sm"
        />
        <span className="text-xs text-muted-foreground">{suffix}</span>
      </div>
    </Field>
  )
}

/**
 * Confirm-before-removing-a-path-with-steps: shared by every block editor
 * whose paths spawn their own step subtree the way a branch path does
 * (reply_buttons' button paths, request_csat's rating paths, and — since
 * branch-editor.tsx adopted this hook too — branch's own paths). A path with
 * no nested steps removes immediately (nothing to lose); one with steps opens
 * a confirm dialog naming the step count first. Keyed by the path's own
 * `key`, never an array index — an index drifts the moment the paths array
 * reorders or gains/loses an entry between the click and the confirm (the
 * editors had drifted onto index vs key independently before this was pulled
 * out). Generic over the path shape (`KeyedPath` has a `label`; branch's own
 * `BranchPath` doesn't) — `labelOf` picks what the confirm dialog names.
 */
export function usePathRemovalConfirm<T extends { key: string; steps: TreeStep[] }>(
  paths: T[],
  onRemove: (key: string) => void,
  labelOf: (path: T) => string
) {
  const intl = useIntl()
  const [confirmKey, setConfirmKey] = useState<string | null>(null)
  const confirmPath = paths.find((p) => p.key === confirmKey) ?? null

  const requestRemove = (path: T) => {
    if (countSteps(path.steps) > 0) setConfirmKey(path.key)
    else onRemove(path.key)
  }

  const confirmDialog = (
    <ConfirmDeleteDialog
      open={confirmKey !== null}
      onOpenChange={(open) => !open && setConfirmKey(null)}
      title={
        confirmPath
          ? intl.formatMessage(
              { id: 'admin.automation.steps.removePathTitle', defaultMessage: 'Remove “{name}”?' },
              { name: labelOf(confirmPath) }
            )
          : ''
      }
      description={
        confirmPath
          ? intl.formatMessage(
              {
                id: 'admin.automation.steps.removePathDescription',
                defaultMessage:
                  '{count, plural, one {Its # step will be removed with it.} other {Its # steps will be removed with it.}}',
              },
              { count: countSteps(confirmPath.steps) }
            )
          : ''
      }
      onConfirm={() => {
        if (confirmKey !== null) onRemove(confirmKey)
        setConfirmKey(null)
      }}
    />
  )

  return { requestRemove, confirmDialog }
}

/**
 * Swap a path with its adjacent neighbor (dir -1 = up, +1 = down) — shared by
 * branch-editor and reply-buttons-editor's up/down reorder buttons (both
 * reimplemented this by hand before being pulled out here). A thin wrapper
 * over @dnd-kit/sortable's `arrayMove` (already the drag-reorder primitive in
 * 4 other admin surfaces) rather than a hand-rolled index swap; no-ops past
 * either end, returning the SAME array reference so callers can cheaply check
 * `next === paths` to skip a no-op update.
 */
export function movePathAdjacent<T>(paths: T[], i: number, dir: -1 | 1): T[] {
  const j = i + dir
  if (j < 0 || j >= paths.length) return paths
  return arrayMove(paths, i, j)
}

/** The amount+unit duration input, shared by the wait step (wait-editor.tsx)
 *  and the snooze action's relative-duration mode (action-editor.tsx) so the
 *  two pick the same way. The amount field commits its clamp on blur/Enter
 *  via ClampedIntInput; the unit select still applies immediately (it isn't
 *  free-typed, so there's nothing to fight). */
export function DurationInput({
  seconds,
  onChange,
}: {
  seconds: number
  onChange: (seconds: number) => void
}) {
  const intl = useIntl()
  const { amount, unit } = secondsToWaitParts(seconds)
  const unitSeconds = (u: WaitUnit) => WAIT_UNITS.find((w) => w.value === u)!.seconds

  return (
    <div className="flex items-center gap-1.5">
      <ClampedIntInput
        value={amount}
        min={0}
        max={Infinity}
        onCommit={(next) => onChange(next * unitSeconds(unit))}
        className="h-8 w-20 text-sm"
      />
      <Select value={unit} onValueChange={(u) => onChange(amount * unitSeconds(u as WaitUnit))}>
        <SelectTrigger size="sm" className="flex-1">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {WAIT_UNITS.map((u) => (
            <SelectItem key={u.value} value={u.value}>
              {intl.formatMessage(WAIT_UNIT_NAME_MESSAGES[u.value])}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  )
}
