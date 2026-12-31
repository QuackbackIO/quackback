/**
 * Shared field components for the status incident composers: the
 * affected-services checklist (report/schedule dialogs + editor sidebar)
 * and the quiet template picker.
 */
import { FormattedMessage, useIntl } from 'react-intl'
import { useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { DocumentTextIcon, PlusIcon, XMarkIcon } from '@heroicons/react/24/outline'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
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
}: {
  kind: StatusIncidentKind
  value: AffectedRow[]
  onChange: (next: AffectedRow[]) => void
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
            className="flex items-center gap-3 border-b border-border/40 px-3 py-2 last:border-b-0"
          >
            <Checkbox checked={checked} onCheckedChange={() => toggle(c.id)} />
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
          </div>
        )
      })}
    </div>
  )
}

/**
 * The services an incident affects, for a narrow column: each with its
 * status under its name and a remove button, and Add for the others.
 */
export function AffectedServicesList({
  kind,
  linked,
  value,
  onChange,
}: {
  kind: StatusIncidentKind
  /** The services as the incident has them, to name one the list of choices leaves out. */
  linked: ReadonlyArray<{ componentId: string; name: string }>
  value: AffectedRow[]
  onChange: (next: AffectedRow[]) => void
}) {
  const intl = useIntl()
  const { data, isLoading, isError } = useQuery(statusComponentQueries.choices())
  const components = useMemo(() => flattenComponents(data), [data])

  // The list says it is loading, failed or empty; there is nothing to add yet.
  if (isLoading || isError || components.length === 0) {
    return <AffectedComponentsField kind={kind} value={value} onChange={onChange} />
  }

  const groups = new Map(components.map((c) => [c.id, c.groupName]))
  const names = new Map<string, string>([
    ...linked.map((c): [string, string] => [c.componentId, c.name]),
    ...components.map((c): [string, string] => [c.id, c.name]),
  ])
  const rows = value.filter((v) => names.has(v.componentId))
  if (rows.length === 0) return null
  return (
    <ul className="rounded-lg border border-border/50">
      {rows.map((row) => (
        <li
          key={row.componentId}
          data-affected-service={row.componentId}
          className="flex items-center gap-2 border-b border-border/40 py-2 ps-3 pe-1 last:border-b-0"
        >
          <div className="min-w-0 flex-1">
            <span className="block break-words text-sm">
              <span dir="auto">{names.get(row.componentId)}</span>
              {groups.get(row.componentId) && (
                <span className="ms-1.5 text-xs text-muted-foreground">
                  · {groups.get(row.componentId)}
                </span>
              )}
            </span>
            <StatusSelect
              value={row.componentStatus}
              options={componentStatusOptions(intl)}
              onChange={(v) =>
                onChange(
                  value.map((r) =>
                    r.componentId === row.componentId
                      ? { ...r, componentStatus: v as StatusComponentStatus }
                      : r
                  )
                )
              }
            />
          </div>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            className="shrink-0 text-muted-foreground max-sm:size-11"
            aria-label={intl.formatMessage(
              { id: 'admin.status.maintenance.removeNamed', defaultMessage: 'Remove {name}' },
              { name: names.get(row.componentId) }
            )}
            onClick={() => onChange(value.filter((r) => r.componentId !== row.componentId))}
          >
            <XMarkIcon className="size-4" aria-hidden="true" />
          </Button>
        </li>
      ))}
    </ul>
  )
}

/** Add, beside the Affected services heading: the services not affected yet. */
export function AddAffectedService({
  kind,
  value,
  onChange,
}: {
  kind: StatusIncidentKind
  value: AffectedRow[]
  onChange: (next: AffectedRow[]) => void
}) {
  const intl = useIntl()
  const [open, setOpen] = useState(false)
  const { data } = useQuery(statusComponentQueries.choices())
  const taken = new Set(value.map((v) => v.componentId))
  const free = flattenComponents(data).filter((c) => !taken.has(c.id))
  if (free.length === 0) return null
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          className="relative inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground pointer-coarse:after:absolute pointer-coarse:after:-inset-3"
        >
          <PlusIcon className="size-3.5" aria-hidden="true" />
          {intl.formatMessage({ id: 'admin.shell.detailSidebar.add', defaultMessage: 'Add' })}
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" className="max-h-72 w-56 overflow-y-auto p-1">
        {free.map((c) => (
          <button
            key={c.id}
            type="button"
            dir="auto"
            onClick={() => {
              onChange([
                ...value,
                { componentId: c.id, componentStatus: defaultAffectedStatus(kind) },
              ])
              setOpen(false)
            }}
            className="block w-full rounded px-2 py-1.5 text-start text-sm transition-colors hover:bg-muted/50 max-sm:py-2.5"
          >
            {c.name}
            {c.groupName && (
              <span className="ms-1.5 text-xs text-muted-foreground">· {c.groupName}</span>
            )}
          </button>
        ))}
      </PopoverContent>
    </Popover>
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
  className,
  labelClassName,
}: {
  label: string
  className?: string
  labelClassName?: string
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
          className={cn(
            'inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-xs text-muted-foreground hover:text-foreground hover:bg-muted transition-colors',
            className
          )}
        >
          <DocumentTextIcon className="size-3.5" />
          <span className={labelClassName}>{label}</span>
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
