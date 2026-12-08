/**
 * Shared field components for the status incident composers: the
 * affected-services checklist (report/schedule dialogs + editor sidebar)
 * and the quiet template picker.
 */
import { FormattedMessage, useIntl } from 'react-intl'
import { useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { DocumentTextIcon } from '@heroicons/react/24/outline'
import { Badge } from '@/components/ui/badge'
import { cn } from '@/lib/shared/utils'
import { Checkbox } from '@/components/ui/checkbox'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { StatusSelect } from '@/components/shared/sidebar-primitives'
import {
  statusComponentQueries,
  statusTemplateQueries,
  type StatusComponentChoices,
} from '@/lib/client/queries/status'
import {
  componentStatusOptions,
  lifecycleLabel,
  defaultAffectedStatus,
  type StatusComponentStatus,
  type StatusIncidentImpact,
  type StatusIncidentKind,
  type StatusIncidentLifecycle,
} from './status-admin-colors'

export interface AffectedRow {
  componentId: string
  componentStatus: StatusComponentStatus
}

interface FlatComponent {
  id: string
  name: string
  groupName: string | null
}

function flattenComponents(data: StatusComponentChoices | undefined): FlatComponent[] {
  if (!data) return []
  const flat: FlatComponent[] = []
  for (const group of data.groups) {
    for (const c of group.components) flat.push({ id: c.id, name: c.name, groupName: group.name })
  }
  for (const c of data.ungrouped) flat.push({ id: c.id, name: c.name, groupName: null })
  return flat
}

/** Checklist of services with an inline colored status picker for each
 *  checked row — shared by the create dialogs and the editor sidebar. */
export function AffectedComponentsField({
  kind,
  value,
  onChange,
  stacked = false,
}: {
  kind: StatusIncidentKind
  value: AffectedRow[]
  onChange: (next: AffectedRow[]) => void
  /** Each checked service's status on a line under its name, for a narrow
   *  column, so a name never gives way to its status. */
  stacked?: boolean
}) {
  const intl = useIntl()
  const { data, isLoading, isError, refetch } = useQuery(statusComponentQueries.choices())
  const components = useMemo(() => flattenComponents(data), [data])
  const byId = useMemo(() => new Map(value.map((v) => [v.componentId, v.componentStatus])), [value])

  function toggle(id: string) {
    if (byId.has(id)) {
      onChange(value.filter((v) => v.componentId !== id))
    } else {
      onChange([...value, { componentId: id, componentStatus: defaultAffectedStatus(kind) }])
    }
  }

  function setStatus(id: string, status: StatusComponentStatus) {
    onChange(value.map((v) => (v.componentId === id ? { ...v, componentStatus: status } : v)))
  }

  if (isLoading)
    return (
      <p className="text-xs text-muted-foreground">
        <FormattedMessage
          id="admin.status.incidentFields.loadingServices"
          defaultMessage="Loading services…"
        />
      </p>
    )
  // A failed load is not an empty list: saying "No services yet" would send
  // the admin off to create services that already exist.
  if (isError) {
    return (
      <p className="text-xs text-destructive">
        <FormattedMessage
          id="admin.status.incidentFields.loadFailed"
          defaultMessage="Couldn't load services."
        />{' '}
        <button type="button" className="underline" onClick={() => void refetch()}>
          <FormattedMessage id="admin.status.incidentFields.tryAgain" defaultMessage="Try again" />
        </button>
      </p>
    )
  }
  if (components.length === 0) {
    return (
      <p className="text-xs text-muted-foreground">
        <FormattedMessage
          id="admin.status.incidentFields.noServicesYetCreate"
          defaultMessage="No services yet. Create one first."
        />
      </p>
    )
  }

  return (
    <div className="space-y-1 rounded-lg border border-border/50">
      {components.map((c) => {
        const status = byId.get(c.id)
        const checked = status !== undefined
        return (
          <div
            key={c.id}
            className={cn(
              'flex gap-3 border-b border-border/40 px-3 py-2 last:border-b-0',
              stacked ? 'items-start' : 'items-center'
            )}
          >
            <Checkbox
              checked={checked}
              onCheckedChange={() => toggle(c.id)}
              className={stacked ? 'mt-0.5' : undefined}
            />
            {stacked ? (
              <div className="min-w-0 flex-1">
                <span className="block break-words text-sm">
                  <span dir="auto">{c.name}</span>
                  {c.groupName && (
                    <span className="ms-1.5 text-xs text-muted-foreground">· {c.groupName}</span>
                  )}
                </span>
                {checked && (
                  <div className="mt-0.5">
                    <StatusSelect
                      value={status}
                      options={componentStatusOptions(intl)}
                      onChange={(v) => setStatus(c.id, v as StatusComponentStatus)}
                    />
                  </div>
                )}
              </div>
            ) : (
              <>
                <span className="flex-1 min-w-0 truncate text-sm">
                  <span dir="auto">{c.name}</span>
                  {c.groupName && (
                    <span className="ms-1.5 text-xs text-muted-foreground">· {c.groupName}</span>
                  )}
                </span>
                {checked && (
                  <StatusSelect
                    value={status}
                    options={componentStatusOptions(intl)}
                    onChange={(v) => setStatus(c.id, v as StatusComponentStatus)}
                  />
                )}
              </>
            )}
          </div>
        )
      })}
    </div>
  )
}

export interface TemplateApplyPayload {
  id: string
  title: string
  body: string
  impact: StatusIncidentImpact
  componentIds: string[]
}

/** Quiet popover trigger for applying a template — sits on a field label
 *  row without competing with the fields themselves. Renders nothing when
 *  no templates exist. */
export function TemplatePickerButton({
  label,
  onApply,
}: {
  label: string
  onApply: (template: TemplateApplyPayload) => void
}) {
  const { data: templates } = useQuery(statusTemplateQueries.list())
  const [open, setOpen] = useState(false)
  if (!templates || templates.length === 0) return null

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-xs text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
        >
          <DocumentTextIcon className="h-3.5 w-3.5" />
          {label}
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-64 p-1">
        {templates.map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => {
              onApply(t)
              setOpen(false)
            }}
            className="w-full rounded px-2 py-1.5 text-start text-sm hover:bg-muted/50 transition-colors"
          >
            <span className="block font-medium">
              <span dir="auto">{t.name}</span>
            </span>
            <span className="block text-xs text-muted-foreground truncate">
              <span dir="auto">{t.title}</span>
            </span>
          </button>
        ))}
      </PopoverContent>
    </Popover>
  )
}

const LIFECYCLE_VARIANT: Record<StatusIncidentLifecycle, 'success' | 'warning' | 'secondary'> = {
  investigating: 'warning',
  identified: 'warning',
  monitoring: 'warning',
  resolved: 'secondary',
  scheduled: 'secondary',
  in_progress: 'warning',
  verifying: 'warning',
  completed: 'secondary',
}

/**
 * The sentence-case lifecycle badge used by list rows and overview cards. A
 * finished incident or maintenance window is the normal end state, so it reads
 * as muted text instead of a badge.
 */
export function LifecycleBadge({ status }: { status: StatusIncidentLifecycle }) {
  const intl = useIntl()
  if (status === 'resolved' || status === 'completed') {
    return <span className="text-xs text-muted-foreground">{lifecycleLabel(intl, status)}</span>
  }
  return (
    <Badge variant={LIFECYCLE_VARIANT[status]} size="sm">
      {lifecycleLabel(intl, status)}
    </Badge>
  )
}

/** The tone of each lifecycle badge variant as quiet text: warn, ok or muted ink. */
const LIFECYCLE_TEXT: Record<'success' | 'warning' | 'secondary', string> = {
  warning: 'text-warning',
  success: 'text-success',
  secondary: 'text-muted-foreground',
}

/** A lifecycle as a dot and a label in its tone, for a table's status column. */
export function LifecycleText({ status }: { status: StatusIncidentLifecycle }) {
  const intl = useIntl()
  return (
    <span
      data-lifecycle={status}
      className={cn(
        'inline-flex min-w-0 items-center gap-1.5 text-xs font-medium',
        LIFECYCLE_TEXT[LIFECYCLE_VARIANT[status]]
      )}
    >
      <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-current" />
      <span className="truncate">{lifecycleLabel(intl, status)}</span>
    </span>
  )
}

/** Map a template's component ids onto affected rows with the kind's
 *  default status — shared by both create dialogs. */
export function templateToAffectedRows(
  componentIds: string[],
  kind: StatusIncidentKind
): AffectedRow[] {
  return componentIds.map((id) => ({
    componentId: id,
    componentStatus: defaultAffectedStatus(kind),
  }))
}
