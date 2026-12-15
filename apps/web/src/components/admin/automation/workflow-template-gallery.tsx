/**
 * "Create from template" gallery. Category rail + cards that show trigger,
 * class, and the dependencies the admin will hit after create.
 */
import { useState } from 'react'
import { FormattedMessage, useIntl } from 'react-intl'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Badge } from '@/components/ui/badge'
import { STEP_TILE } from './workflow-builder/step-visuals'
import { cn } from '@/lib/shared/utils'
import {
  WORKFLOW_TEMPLATE_CATEGORIES,
  templateGalleryChips,
  workflowTemplateCategoryCount,
  workflowTemplatesByCategory,
  TEMPLATE_CHIP_MESSAGES,
  type TemplateGalleryChip,
  type WorkflowTemplate,
  type WorkflowTemplateCategory,
} from './workflow-templates'
import { useWorkspaceSettings } from '@/lib/client/hooks/use-root-context'

interface WorkflowTemplateGalleryProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  onSelect: (template: WorkflowTemplate) => void
}

export function WorkflowTemplateGallery({
  open,
  onOpenChange,
  onSelect,
}: WorkflowTemplateGalleryProps) {
  const intl = useIntl()
  const [category, setCategory] = useState<WorkflowTemplateCategory>('popular')
  const templates = workflowTemplatesByCategory(category)
  const settings = useWorkspaceSettings()
  const assistant = settings?.publicWidgetConfig?.messenger?.assistant
  const quinnOn = Boolean(assistant?.enabled && assistant?.respond)

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[660px] p-0 gap-0 overflow-hidden">
        <DialogHeader className="px-5 pt-5 pb-0 space-y-1">
          <DialogTitle>
            {intl.formatMessage({
              id: 'automation.templates.galleryTitle',
              defaultMessage: 'Start from a template',
            })}
          </DialogTitle>
          <DialogDescription>
            {intl.formatMessage({
              id: 'automation.templates.galleryDescription',
              defaultMessage:
                'Ready-made workflows for the things every team automates. Created as a draft; anything marked "needs setup" is flagged until you point it at your own teams and options.',
            })}
          </DialogDescription>
        </DialogHeader>
        <div className="flex min-h-[26rem] gap-4 px-5 pb-4 pt-3.5">
          <nav
            className="flex w-32 shrink-0 flex-col gap-px"
            aria-label={intl.formatMessage({
              id: 'automation.templates.categories',
              defaultMessage: 'Template categories',
            })}
          >
            {WORKFLOW_TEMPLATE_CATEGORIES.map((c) => {
              const count = workflowTemplateCategoryCount(c.key)
              const selected = category === c.key
              return (
                <button
                  key={c.key}
                  type="button"
                  onClick={() => setCategory(c.key)}
                  className={cn(
                    'flex items-center justify-between rounded-md px-2.5 py-1.5 text-start text-[13px] font-medium transition-colors',
                    selected
                      ? 'bg-muted text-foreground'
                      : 'text-muted-foreground hover:bg-muted/60 hover:text-foreground'
                  )}
                >
                  {intl.formatMessage(c.label)}
                  <span className="text-[11px] font-medium text-muted-foreground">{count}</span>
                </button>
              )
            })}
          </nav>
          <div className="min-w-0 flex-1 overflow-y-auto">
            <div className="grid grid-cols-1 content-start gap-2.5 sm:grid-cols-2">
              {templates.map((template) => (
                <TemplateCard
                  key={template.id}
                  template={template}
                  chips={templateGalleryChips(template, { quinnOn })}
                  onSelect={onSelect}
                />
              ))}
              {templates.length === 0 && (
                <p className="col-span-full text-sm text-muted-foreground">
                  {intl.formatMessage({
                    id: 'automation.templates.emptyCategory',
                    defaultMessage: 'No templates in this category yet.',
                  })}
                </p>
              )}
            </div>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}

function chipClass(chip: TemplateGalleryChip): string {
  const highlighted =
    (chip.kind === 'class' && chip.label === TEMPLATE_CHIP_MESSAGES.customerFacing) ||
    chip.kind === 'prereq' ||
    chip.kind === 'setup'
  return `border-transparent ${highlighted ? STEP_TILE : 'bg-muted text-muted-foreground'}`
}

function TemplateCard({
  template,
  chips,
  onSelect,
}: {
  template: WorkflowTemplate
  chips: TemplateGalleryChip[]
  onSelect: (template: WorkflowTemplate) => void
}) {
  const intl = useIntl()
  const Icon = template.icon
  const [preview, setPreview] = useState<'product' | 'bug' | 'billing' | 'sales' | null>(null)

  return (
    <div className="flex flex-col">
      <button
        type="button"
        onClick={() => onSelect(template)}
        className="flex flex-1 flex-col rounded-[11px] border bg-card px-3 py-2.5 text-start transition-colors hover:border-primary/40 hover:shadow-sm"
      >
        <div className="flex items-center gap-2">
          <span
            className={cn('grid size-[26px] shrink-0 place-items-center rounded-lg', STEP_TILE)}
          >
            {template.id === 'front-door-triage-bot' ? (
              <img alt="" src="/illustrations/workflow.svg" className="size-6" />
            ) : (
              <Icon className="size-3.5" />
            )}
          </span>
          <span className="text-[13px] font-semibold leading-tight">
            {intl.formatMessage(template.title)}
          </span>
        </div>
        <p className="mt-1.5 mb-2 text-[11px] leading-snug text-muted-foreground">
          {intl.formatMessage(template.benefit)}
        </p>
        <div className="mt-auto flex flex-wrap gap-1">
          {chips.map((chip) => (
            <Badge
              key={`${chip.kind}-${chip.label.id}`}
              size="sm"
              variant="outline"
              className={cn('max-w-full whitespace-normal text-start', chipClass(chip))}
            >
              {intl.formatMessage(chip.label, chip.values)}
            </Badge>
          ))}
        </div>
      </button>
      {template.id === 'front-door-triage-bot' && (
        <details className="mt-1 px-2 text-xs">
          <summary className="cursor-pointer py-1 font-medium">
            <FormattedMessage
              id="admin.automation.pathPreview.preview"
              defaultMessage="Preview a reply"
            />
          </summary>
          <div className="flex flex-wrap gap-1">
            {(['product', 'bug', 'billing', 'sales'] as const).map((k) => (
              <button
                type="button"
                key={k}
                className="rounded-md border px-2 py-1.5 aria-pressed:border-foreground/50 aria-pressed:bg-primary/20 aria-pressed:font-semibold aria-pressed:text-foreground"
                aria-pressed={preview === k}
                onClick={() => setPreview(k)}
              >
                {k === 'product' ? (
                  <FormattedMessage
                    id="admin.automation.pathPreview.product"
                    defaultMessage="Product question"
                  />
                ) : k === 'sales' ? (
                  <FormattedMessage
                    id="admin.automation.pathPreview.sales"
                    defaultMessage="Talk to sales"
                  />
                ) : k === 'bug' ? (
                  <FormattedMessage
                    id="admin.automation.pathPreview.bug"
                    defaultMessage="Report a bug"
                  />
                ) : (
                  <FormattedMessage
                    id="admin.automation.pathPreview.billing"
                    defaultMessage="Billing"
                  />
                )}
              </button>
            ))}
          </div>
          <p className="py-2" aria-live="polite">
            {preview === 'product' ? (
              <FormattedMessage
                id="admin.automation.pathPreview.answer"
                defaultMessage="Let the assistant answer and route escalations by issue type."
              />
            ) : preview === 'sales' ? (
              <FormattedMessage
                id="admin.automation.pathPreview.contact"
                defaultMessage="Collect an email, tag the conversation and assign it to sales."
              />
            ) : preview === 'bug' ? (
              <FormattedMessage
                id="admin.automation.pathPreview.collect"
                defaultMessage="Ask which area is affected, then create a ticket."
              />
            ) : preview === 'billing' ? (
              <FormattedMessage
                id="admin.automation.pathPreview.route"
                defaultMessage="Assign to a team, apply a service policy and show the reply time."
              />
            ) : null}
          </p>
        </details>
      )}
    </div>
  )
}
