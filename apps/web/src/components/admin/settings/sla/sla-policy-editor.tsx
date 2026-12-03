import { useState } from 'react'
import { defineMessages, FormattedMessage, useIntl } from 'react-intl'
import { Link } from '@tanstack/react-router'
import { useMutation, useQuery } from '@tanstack/react-query'
import { toast } from 'sonner'
import { createSlaPolicyFn, updateSlaPolicyFn, type SlaPolicyDTO } from '@/lib/server/functions/sla'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { INLINE_LINK } from '@/components/admin/settings/inline-link'
import { errorText } from '@/lib/client/error-text'
import { slaOfficeHoursQuery } from './sla-queries'
import { TARGET_KEYS, TARGET_LABELS, type TargetKey } from './sla-words'

/** Which policy the editor dialog holds: a fresh one, a clone seed, or an edit. */
export type EditorState =
  { mode: 'create'; seed: SlaPolicyDTO | null } | { mode: 'edit'; policy: SlaPolicyDTO } | null

const NO_REMOVAL = {
  id: 'admin.settings.sla.editor.noRemoval',
  defaultMessage: 'Targets can be changed but not removed once set',
}

// ── Duration targets: integer + unit, stored as seconds ─────────────────────

type DurationUnit = 'm' | 'h' | 'd'
const UNIT_SECS: Record<DurationUnit, number> = { m: 60, h: 3600, d: 86400 }
const UNIT_LABELS = defineMessages({
  m: { id: 'admin.settings.sla.editor.minutes', defaultMessage: 'minutes' },
  h: { id: 'admin.settings.sla.editor.hours', defaultMessage: 'hours' },
  d: { id: 'admin.settings.sla.editor.days', defaultMessage: 'days' },
})

export interface DurationDraft {
  value: string
  unit: DurationUnit
}

/** Seconds → the largest exact unit, for editing ("14400" → 4 h). */
export function toDraft(secs: number | null): DurationDraft {
  if (!secs) return { value: '', unit: 'h' }
  if (secs % 86400 === 0) return { value: String(secs / 86400), unit: 'd' }
  if (secs % 3600 === 0) return { value: String(secs / 3600), unit: 'h' }
  return { value: String(Math.max(1, Math.round(secs / 60))), unit: 'm' }
}

/** Draft → seconds; null = unset, undefined = invalid input. */
export function toSecs(draft: DurationDraft): number | null | undefined {
  const raw = draft.value.trim()
  if (raw === '') return null
  const n = Number(raw)
  if (!Number.isInteger(n) || n <= 0) return undefined
  return n * UNIT_SECS[draft.unit]
}

export function PolicyEditorDialog({
  editor,
  onClose,
  onSaved,
}: {
  editor: NonNullable<EditorState>
  onClose: () => void
  onSaved: () => void
}) {
  const intl = useIntl()
  const editing = editor.mode === 'edit' ? editor.policy : null
  const seed = editor.mode === 'create' ? editor.seed : editing

  const [name, setName] = useState(
    editor.mode === 'create' && editor.seed
      ? intl.formatMessage(
          { id: 'admin.settings.sla.editor.copyName', defaultMessage: '{name} (copy)' },
          { name: editor.seed.name }
        )
      : (seed?.name ?? '')
  )
  const [targets, setTargets] = useState<Record<TargetKey, DurationDraft>>({
    firstResponseTargetSecs: toDraft(seed?.firstResponseTargetSecs ?? null),
    nextResponseTargetSecs: toDraft(seed?.nextResponseTargetSecs ?? null),
    timeToCloseTargetSecs: toDraft(seed?.timeToCloseTargetSecs ?? null),
    timeToResolveTargetSecs: toDraft(seed?.timeToResolveTargetSecs ?? null),
  })
  const [pauseOnSnooze, setPauseOnSnooze] = useState(seed?.pauseOnSnooze ?? true)
  const [pauseOnPending, setPauseOnPending] = useState(seed?.pauseOnPending ?? true)
  const [error, setError] = useState<string | null>(null)

  const { data: officeHours } = useQuery(slaOfficeHoursQuery)
  const officeHoursEnabled = officeHours?.officeHoursEnabled ?? false
  // The pending pause only moves the ticket's resolve clock; without a
  // time-to-resolve target the flag is inert (the policy row likewise hides
  // its chip then), so the switch stays off-limits until one is set.
  const hasResolveTarget = toSecs(targets.timeToResolveTargetSecs) != null

  const saveMutation = useMutation({
    mutationFn: async () => {
      const parsed = {} as Record<TargetKey, number | null>
      for (const key of TARGET_KEYS) {
        const secs = toSecs(targets[key])
        if (secs === undefined) {
          throw new EditorError(
            intl.formatMessage(
              {
                id: 'admin.settings.sla.editor.wholeNumber',
                defaultMessage: '{target}: enter a whole number',
              },
              { target: intl.formatMessage(TARGET_LABELS[key]) }
            )
          )
        }
        // Targets may be added or changed, never removed once set (the server
        // enforces the same rule).
        if (editing && editing[key] != null && secs === null) {
          throw new EditorError(intl.formatMessage(NO_REMOVAL))
        }
        parsed[key] = secs
      }
      if (!name.trim()) {
        throw new EditorError(
          intl.formatMessage({
            id: 'admin.settings.sla.editor.nameRequired',
            defaultMessage: 'Give the policy a name',
          })
        )
      }
      if (Object.values(parsed).every((v) => v === null)) {
        throw new EditorError(
          intl.formatMessage({
            id: 'admin.settings.sla.editor.oneTarget',
            defaultMessage: 'Set at least one target',
          })
        )
      }
      const payload = {
        name: name.trim(),
        ...parsed,
        pauseOnSnooze,
        pauseOnPending,
      }
      if (editing) {
        const result = await updateSlaPolicyFn({ data: { id: editing.id, ...payload } })
        // The one refusal the server answers with: a target removed.
        if (!result.ok) throw new EditorError(intl.formatMessage(NO_REMOVAL))
        return
      }
      await createSlaPolicyFn({ data: payload })
    },
    onSuccess: () => {
      toast.success(
        editing
          ? intl.formatMessage({
              id: 'admin.settings.sla.editor.updated',
              defaultMessage: 'Policy updated',
            })
          : intl.formatMessage({
              id: 'admin.settings.sla.editor.created',
              defaultMessage: 'Policy created',
            })
      )
      onSaved()
    },
    onError: (err) => {
      const failed = intl.formatMessage({
        id: 'admin.settings.sla.editor.saveFailed',
        defaultMessage: 'Failed to save policy',
      })
      if (err instanceof EditorError) setError(errorText(err, failed))
      else toast.error(errorText(err, failed))
    },
  })

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>
            {editing ? (
              <FormattedMessage
                id="admin.settings.sla.editor.editTitle"
                defaultMessage="Edit SLA policy"
              />
            ) : (
              <FormattedMessage
                id="admin.settings.sla.editor.newTitle"
                defaultMessage="New SLA policy"
              />
            )}
          </DialogTitle>
          <DialogDescription>
            <FormattedMessage
              id="admin.settings.sla.editor.description"
              defaultMessage="Response targets count from the customer's message; the resolve target clocks the linked ticket to a resolved status. Leave a target empty to skip it; at least one is required."
            />
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="sla-policy-name">
              <FormattedMessage id="admin.settings.sla.editor.name" defaultMessage="Name" />
            </Label>
            <Input
              id="sla-policy-name"
              dir="auto"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={intl.formatMessage({
                id: 'admin.settings.sla.editor.namePlaceholder',
                defaultMessage: 'e.g. Premium support',
              })}
              maxLength={120}
            />
          </div>

          <div className="space-y-2.5">
            {TARGET_KEYS.map((key) => {
              const field = { key, label: intl.formatMessage(TARGET_LABELS[key]) }
              const draft = targets[field.key]
              const locked = !!editing && editing[field.key] != null
              return (
                <div key={field.key} className="flex items-center gap-2">
                  <Label htmlFor={`sla-${field.key}`} className="w-28 shrink-0 text-xs">
                    {field.label}
                  </Label>
                  <Input
                    id={`sla-${field.key}`}
                    type="number"
                    min={1}
                    step={1}
                    value={draft.value}
                    onChange={(e) =>
                      setTargets((t) => ({
                        ...t,
                        [field.key]: { ...draft, value: e.target.value },
                      }))
                    }
                    placeholder={
                      locked
                        ? undefined
                        : intl.formatMessage({
                            id: 'admin.settings.sla.editor.off',
                            defaultMessage: 'Off',
                          })
                    }
                    className="h-8 w-24 text-sm"
                  />
                  <Select
                    value={draft.unit}
                    onValueChange={(unit) =>
                      setTargets((t) => ({
                        ...t,
                        [field.key]: { ...draft, unit: unit as DurationUnit },
                      }))
                    }
                  >
                    <SelectTrigger
                      size="sm"
                      className="w-28"
                      aria-label={intl.formatMessage(
                        { id: 'admin.settings.sla.editor.unit', defaultMessage: '{target} unit' },
                        { target: field.label }
                      )}
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {(Object.keys(UNIT_SECS) as DurationUnit[]).map((u) => (
                        <SelectItem key={u} value={u}>
                          {intl.formatMessage(UNIT_LABELS[u])}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              )
            })}
            {editing && (
              <p className="text-[11px] text-muted-foreground">
                <FormattedMessage
                  id="admin.settings.sla.editor.editHint"
                  defaultMessage="Targets can be changed but not removed once set. Edits only affect conversations the policy is applied to afterwards."
                />
              </p>
            )}
          </div>

          <div className="flex items-center justify-between py-1">
            <div className="pe-4">
              <Label htmlFor="sla-pause-on-snooze" className="text-sm font-medium cursor-pointer">
                <FormattedMessage
                  id="admin.settings.sla.editor.pauseSnoozed"
                  defaultMessage="Pause while snoozed"
                />
              </Label>
              <p className="mt-0.5 text-xs text-muted-foreground">
                <FormattedMessage
                  id="admin.settings.sla.editor.pauseSnoozedHint"
                  defaultMessage="Stop the clocks while the conversation is snoozed."
                />
              </p>
            </div>
            <Switch
              id="sla-pause-on-snooze"
              checked={pauseOnSnooze}
              onCheckedChange={setPauseOnSnooze}
            />
          </div>

          <div className="flex items-center justify-between py-1">
            <div className="pe-4">
              <Label htmlFor="sla-pause-on-pending" className="text-sm font-medium cursor-pointer">
                <FormattedMessage
                  id="admin.settings.sla.editor.pausePending"
                  defaultMessage="Pause while pending"
                />
              </Label>
              <p className="mt-0.5 text-xs text-muted-foreground">
                <FormattedMessage
                  id="admin.settings.sla.editor.pausePendingHint"
                  defaultMessage="Stop a ticket's resolve clock while it waits in a pending status (on the customer or a third party)."
                />
                {!hasResolveTarget && (
                  <>
                    {' '}
                    <FormattedMessage
                      id="admin.settings.sla.editor.pausePendingInert"
                      defaultMessage="Inert without a time-to-resolve target."
                    />
                  </>
                )}
              </p>
            </div>
            <Switch
              id="sla-pause-on-pending"
              checked={pauseOnPending}
              onCheckedChange={setPauseOnPending}
              disabled={!hasResolveTarget}
            />
          </div>

          <div className="space-y-1.5">
            <Label>
              <FormattedMessage
                id="admin.settings.sla.editor.businessHours"
                defaultMessage="Business hours"
              />
            </Label>
            <p className="text-xs text-muted-foreground">
              {officeHoursEnabled ? (
                <FormattedMessage
                  id="admin.settings.sla.editor.officeHoursOn"
                  defaultMessage="Clocks count only time inside your workspace office hours."
                />
              ) : (
                <FormattedMessage
                  id="admin.settings.sla.editor.officeHoursOff"
                  defaultMessage="Clocks run around the clock. <link>Set office hours</link> to make clocks count only open time."
                  values={{
                    link: (chunks) => (
                      <Link to="/admin/settings/office-hours" className={INLINE_LINK}>
                        {chunks}
                      </Link>
                    ),
                  }}
                />
              )}
            </p>
          </div>

          {error && <p className="text-xs text-destructive">{error}</p>}
        </div>

        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>
            <FormattedMessage id="common.cancel" defaultMessage="Cancel" />
          </Button>
          <Button
            type="button"
            onClick={() => {
              setError(null)
              saveMutation.mutate()
            }}
            disabled={saveMutation.isPending}
          >
            {editing ? (
              <FormattedMessage
                id="admin.settings.sla.editor.saveChanges"
                defaultMessage="Save changes"
              />
            ) : (
              <FormattedMessage
                id="admin.settings.sla.editor.create"
                defaultMessage="Create policy"
              />
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/** Validation errors surfaced inline in the dialog (vs. an error toast). */
class EditorError extends Error {}
