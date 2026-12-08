import { FormattedMessage, useIntl } from 'react-intl'
import { M } from './status-templates-view-messages'
import { useEffect, useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { DocumentDuplicateIcon } from '@heroicons/react/24/outline'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { Label } from '@/components/ui/label'
import { Checkbox } from '@/components/ui/checkbox'
import { Skeleton } from '@/components/ui/skeleton'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { ConfirmDialog } from '@/components/shared/confirm-dialog'
import { EmptyState } from '@/components/shared/empty-state'
import { NewButton } from '@/components/shared/new-button'
import { PageHeader } from '@/components/shared/page-header'
import { SearchInput } from '@/components/shared/search-input'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { StatusTable, StatusTableHead, StatusTableMenu, StatusTableRow } from './status-table'
import {
  statusComponentQueries,
  statusTemplateQueries,
  type StatusIncidentTemplate,
} from '@/lib/client/queries/status'
import {
  useCreateStatusIncidentTemplate,
  useDeleteStatusIncidentTemplate,
  useUpdateStatusIncidentTemplate,
} from '@/lib/client/mutations/status'
import { IMPACT_COLORS, impactLabel, type StatusIncidentImpact } from './status-admin-colors'
import { useStatusAccess } from './status-access'
import {
  EMPTY_TEMPLATE,
  flattenComponents,
  type TemplateFormValues,
} from './status-template-values'
import { toastError } from '@/lib/client/error-notice'

/** Impact dot in a narrow gutter, then Template (name, title), Impact, Used and the menu; below `md` only the first and the menu. */
const TEMPLATE_GRID =
  'grid-cols-[1rem_minmax(0,1fr)_2rem] md:grid-cols-[1rem_minmax(0,1fr)_6rem_7rem_2rem]'

export function StatusTemplatesView() {
  const intl = useIntl()
  const { data: templates, isLoading } = useQuery(statusTemplateQueries.list())
  // Publishers read templates (the composers insert them); only
  // status_page.manage adds, edits or deletes them.
  const { canManage } = useStatusAccess()
  const [editing, setEditing] = useState<StatusIncidentTemplate | null>(null)
  const [creating, setCreating] = useState(false)
  const [deleteTarget, setDeleteTarget] = useState<StatusIncidentTemplate | null>(null)
  const deleteMutation = useDeleteStatusIncidentTemplate()
  const [search, setSearch] = useState('')
  const term = search.trim().toLowerCase()
  const visibleTemplates = (templates ?? []).filter(
    (t) => !term || t.name.toLowerCase().includes(term) || t.title.toLowerCase().includes(term)
  )

  async function confirmDelete() {
    if (!deleteTarget) return
    try {
      await deleteMutation.mutateAsync(deleteTarget.id)
    } catch (error) {
      toastError(error, intl.formatMessage(M.failedToDeleteTemplate))
    } finally {
      setDeleteTarget(null)
    }
  }

  const newButton = canManage ? (
    <NewButton noun="template" onClick={() => setCreating(true)}>
      <FormattedMessage {...M.newTemplate} />
    </NewButton>
  ) : undefined

  return (
    <div className="max-w-5xl w-full flex flex-col flex-1 min-h-0">
      <div className="px-6 pt-4 pb-3">
        <PageHeader
          title={intl.formatMessage({
            id: 'admin.status.nav.templates',
            defaultMessage: 'Templates',
          })}
          actions={
            <>
              <div className="w-56">
                <SearchInput
                  value={search}
                  onChange={setSearch}
                  placeholder={intl.formatMessage(M.searchPlaceholder)}
                />
              </div>
              {newButton}
            </>
          }
        />
      </div>

      <div className="px-6 pb-8">
        {isLoading ? (
          <div className="space-y-2">
            {Array.from({ length: 4 }).map((_, i) => (
              <Skeleton key={i} className="h-11 w-full rounded-lg" />
            ))}
          </div>
        ) : !templates || templates.length === 0 ? (
          <EmptyState
            icon={DocumentDuplicateIcon}
            title={intl.formatMessage(M.noTemplatesYet)}
            description={intl.formatMessage(M.templatesPrefillAnIncidents)}
            className="h-48"
          />
        ) : visibleTemplates.length === 0 ? (
          <EmptyState
            icon={DocumentDuplicateIcon}
            title={intl.formatMessage(M.noResults)}
            className="h-48"
          />
        ) : (
          <StatusTable>
            <StatusTableHead grid={TEMPLATE_GRID}>
              <span>
                <FormattedMessage {...M.templateName} />
              </span>
              <span className="hidden md:block">
                <FormattedMessage {...M.impact} />
              </span>
              <span className="hidden md:block">
                <FormattedMessage {...M.usedHeading} />
              </span>
              <span />
            </StatusTableHead>
            {visibleTemplates.map((t) => (
              <StatusTableRow
                key={t.id}
                grid={TEMPLATE_GRID}
                data-template-row=""
                handle={
                  <span
                    aria-hidden="true"
                    className="size-2 rounded-full"
                    style={{ backgroundColor: IMPACT_COLORS[t.impact] }}
                  />
                }
                menu={
                  canManage ? (
                    <StatusTableMenu label={intl.formatMessage(M.rowActions)}>
                      <DropdownMenuItem onClick={() => setEditing(t)}>
                        {intl.formatMessage({
                          id: 'admin.status.monitors.edit',
                          defaultMessage: 'Edit',
                        })}
                      </DropdownMenuItem>
                      <DropdownMenuItem variant="destructive" onClick={() => setDeleteTarget(t)}>
                        {intl.formatMessage(M.delete)}
                      </DropdownMenuItem>
                    </StatusTableMenu>
                  ) : undefined
                }
              >
                <div className="flex min-w-0 items-center gap-2">
                  {canManage ? (
                    <button
                      type="button"
                      onClick={() => setEditing(t)}
                      dir="auto"
                      className="max-w-full shrink-0 md:max-w-[70%] truncate rounded text-start text-sm font-medium hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                    >
                      {t.name}
                    </button>
                  ) : (
                    <span
                      dir="auto"
                      className="max-w-full shrink-0 md:max-w-[70%] truncate text-sm font-medium"
                    >
                      {t.name}
                    </span>
                  )}
                  <span
                    dir="auto"
                    className="hidden min-w-0 shrink-[4] truncate text-xs text-muted-foreground md:block"
                  >
                    {t.title}
                  </span>
                </div>
                <span className="hidden text-xs text-muted-foreground md:block">
                  {impactLabel(intl, t.impact)}
                </span>
                <span className="hidden text-xs text-muted-foreground md:block">
                  {t.usageCount === 0
                    ? intl.formatMessage(M.unused)
                    : t.usageCount === 1
                      ? intl.formatMessage(M.usedOnce)
                      : intl.formatMessage(M.usedTimes, { count: t.usageCount })}
                </span>
              </StatusTableRow>
            ))}
          </StatusTable>
        )}
      </div>

      {/* The form reads the full service list, which is manage-only too. */}
      {canManage && (
        <>
          <TemplateFormDialog open={creating} onOpenChange={setCreating} mode="create" />
          <TemplateFormDialog
            open={!!editing}
            onOpenChange={(o) => !o && setEditing(null)}
            mode="edit"
            template={editing}
          />

          <ConfirmDialog
            open={!!deleteTarget}
            onOpenChange={(o) => !o && setDeleteTarget(null)}
            title={intl.formatMessage(M.deleteTemplate)}
            description={intl.formatMessage(M.deleteConfirm, {
              name: deleteTarget?.name ?? '',
            })}
            confirmLabel={intl.formatMessage(M.delete)}
            variant="destructive"
            isPending={deleteMutation.isPending}
            onConfirm={confirmDelete}
          />
        </>
      )}
    </div>
  )
}

function TemplateFormDialog({
  open,
  onOpenChange,
  mode,
  template,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  mode: 'create' | 'edit'
  template?: StatusIncidentTemplate | null
}) {
  const intl = useIntl()
  const [values, setValues] = useState<TemplateFormValues>(EMPTY_TEMPLATE)
  const { data: componentsData } = useQuery(statusComponentQueries.list())
  const components = useMemo(() => flattenComponents(componentsData), [componentsData])
  const createMutation = useCreateStatusIncidentTemplate()
  const updateMutation = useUpdateStatusIncidentTemplate()
  const isPending = createMutation.isPending || updateMutation.isPending

  useEffect(() => {
    if (!open) return
    if (mode === 'edit' && template) {
      setValues({
        name: template.name,
        title: template.title,
        body: template.body,
        impact: template.impact,
        componentIds: template.componentIds,
      })
    } else {
      setValues(EMPTY_TEMPLATE)
    }
  }, [open, mode, template])

  function toggleComponent(id: string) {
    setValues((v) => ({
      ...v,
      componentIds: v.componentIds.includes(id)
        ? v.componentIds.filter((c) => c !== id)
        : [...v.componentIds, id],
    }))
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    if (!values.name.trim() || !values.title.trim() || !values.body.trim()) return
    try {
      if (mode === 'edit' && template) {
        await updateMutation.mutateAsync({
          id: template.id,
          name: values.name.trim(),
          title: values.title.trim(),
          body: values.body.trim(),
          impact: values.impact,
          componentIds: values.componentIds,
        })
      } else {
        await createMutation.mutateAsync({
          name: values.name.trim(),
          title: values.title.trim(),
          body: values.body.trim(),
          impact: values.impact,
          componentIds: values.componentIds,
        })
      }
      onOpenChange(false)
    } catch (error) {
      toastError(error, intl.formatMessage(M.failedToSaveTemplate))
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>
            {mode === 'edit'
              ? intl.formatMessage(M.editTemplate)
              : intl.formatMessage(M.newTemplate)}
          </DialogTitle>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="template-name">
              <FormattedMessage {...M.templateName} />
            </Label>
            <Input
              id="template-name"
              dir="auto"
              value={values.name}
              onChange={(e) => setValues((v) => ({ ...v, name: e.target.value }))}
              placeholder={intl.formatMessage(M.eGApiDegradation)}
              required
              autoFocus
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="template-title">
              <FormattedMessage {...M.incidentTitle} />
            </Label>
            <Input
              id="template-title"
              dir="auto"
              value={values.title}
              onChange={(e) => setValues((v) => ({ ...v, title: e.target.value }))}
              required
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="template-body">
              <FormattedMessage {...M.body} />
            </Label>
            <Textarea
              id="template-body"
              dir="auto"
              value={values.body}
              onChange={(e) => setValues((v) => ({ ...v, body: e.target.value }))}
              className="min-h-24"
              required
            />
          </div>
          <div className="space-y-2">
            <Label>
              <FormattedMessage {...M.impact} />
            </Label>
            <Select
              value={values.impact}
              onValueChange={(v) =>
                setValues((val) => ({ ...val, impact: v as StatusIncidentImpact }))
              }
            >
              <SelectTrigger className="w-44">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="minor">{impactLabel(intl, 'minor')}</SelectItem>
                <SelectItem value="major">{impactLabel(intl, 'major')}</SelectItem>
                <SelectItem value="critical">{impactLabel(intl, 'critical')}</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-2">
            <Label>
              <FormattedMessage {...M.defaultAffectedComponents} />
            </Label>
            <div className="max-h-40 overflow-y-auto rounded-lg border border-border/50">
              {components.map((c) => (
                <label
                  key={c.id}
                  className="flex items-center gap-2 border-b border-border/40 px-3 py-2 last:border-b-0"
                >
                  <Checkbox
                    checked={values.componentIds.includes(c.id)}
                    onCheckedChange={() => toggleComponent(c.id)}
                    data-in-label
                  />
                  <span className="text-sm">
                    <span dir="auto">{c.name}</span>
                  </span>
                </label>
              ))}
            </div>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              <FormattedMessage {...M.cancel} />
            </Button>
            <Button
              type="submit"
              disabled={
                !values.name.trim() || !values.title.trim() || !values.body.trim() || isPending
              }
            >
              {isPending
                ? intl.formatMessage(M.saving)
                : mode === 'edit'
                  ? intl.formatMessage(M.saveChanges)
                  : intl.formatMessage(M.createTemplate)}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
