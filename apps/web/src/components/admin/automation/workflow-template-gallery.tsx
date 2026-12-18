import { useState } from 'react'
import { FormattedMessage, useIntl } from 'react-intl'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import {
  ClockIcon,
  PencilSquareIcon,
  ChatBubbleLeftEllipsisIcon,
  ChatBubbleLeftRightIcon,
  MagnifyingGlassIcon,
  SparklesIcon,
  TicketIcon,
} from '@heroicons/react/24/outline'
import { BellIcon, ChevronDownIcon, ChevronRightIcon } from '@heroicons/react/24/solid'
import {
  AUTHORABLE_TRIGGER_TYPES,
  type AuthorableTriggerType,
} from '@/lib/shared/workflow-trigger-types'
import { Input } from '@/components/ui/input'
import { Button } from '@/components/ui/button'
import { triggerText } from './workflow-graph'
import { workflowMessages as M } from './workflow-messages'
import { TemplateShortcut } from './workflow-template-shortcut'
import { STEP_TILE } from './workflow-builder/step-visuals'
import { cn } from '@/lib/shared/utils'
import {
  WORKFLOW_TEMPLATE_CATEGORIES,
  templateGalleryChips,
  WORKFLOW_TEMPLATES,
  workflowTemplatesByCategory,
  type TemplateGalleryChip,
  type WorkflowTemplate,
  type WorkflowTemplateCategory,
} from './workflow-templates'
import { useWorkspaceSettings } from '@/lib/client/hooks/use-root-context'

const STARTERS = [
  { type: 'conversation.created', icon: ChatBubbleLeftRightIcon, hint: M.helpNew },
  { type: 'message.created', icon: ChatBubbleLeftEllipsisIcon, hint: M.helpMessage },
  { type: 'assistant.handed_off', icon: SparklesIcon, hint: M.helpAI, label: M.triggerAI },
  {
    type: 'conversation.customer_unresponsive',
    icon: ClockIcon,
    hint: M.helpQuiet,
    label: M.triggerShort,
  },
  { type: 'sla.approaching_breach', icon: BellIcon, hint: M.helpSla, label: M.triggerSLA },
  { type: 'ticket.created', icon: TicketIcon, hint: M.helpTicket },
] as const

function TriggerChoices({ onCreate }: { onCreate: (type: AuthorableTriggerType) => void }) {
  const intl = useIntl()
  return (
    <>
      <div className="grid gap-2 sm:grid-cols-2 md:grid-cols-3">
        {STARTERS.map((option) => (
          <button
            key={option.type}
            type="button"
            className="group rounded-xl border bg-card p-3 text-start transition-colors hover:border-primary/50 sm:p-4"
            onClick={() => onCreate(option.type)}
          >
            <option.icon className="mb-2 size-[18px] text-foreground/80" />
            <span className="block text-sm font-medium">
              {'label' in option
                ? intl.formatMessage(option.label)
                : triggerText(intl, option.type)}
            </span>
            <span className="mt-1 block text-[13px] text-muted-foreground">
              {intl.formatMessage(option.hint)}
            </span>
          </button>
        ))}
      </div>
      <details className="group mt-2">
        <summary className="flex cursor-pointer list-none items-center gap-1 py-2 text-[13px] font-medium">
          {intl.formatMessage(M.moreTriggers)}
          <ChevronDownIcon className="size-3.5 group-open:rotate-180" />
        </summary>
        <div className="grid gap-1 sm:grid-cols-2">
          {AUTHORABLE_TRIGGER_TYPES.filter(
            (type) => !STARTERS.some((item) => item.type === type)
          ).map((type) => (
            <button
              key={type}
              type="button"
              className="rounded-lg px-2.5 py-2 text-start text-[13px] hover:bg-muted"
              onClick={() => onCreate(type)}
            >
              {triggerText(intl, type)}
            </button>
          ))}
        </div>
      </details>
    </>
  )
}

export function WorkflowTemplateGallery({
  initialMode,
  onClose,
  onSelect,
  onCreate,
}: {
  initialMode: 'templates' | 'scratch'
  onClose: () => void
  onSelect: (template: WorkflowTemplate) => void
  onCreate: (trigger: AuthorableTriggerType) => void
}) {
  const intl = useIntl()
  const t = intl.formatMessage
  const [mode, setMode] = useState(initialMode)
  const [category, setCategory] = useState<WorkflowTemplateCategory | 'all'>('all')
  const [search, setSearch] = useState('')
  const query = search.trim().toLocaleLowerCase(intl.locale)
  const templates = (
    category === 'all' ? WORKFLOW_TEMPLATES : workflowTemplatesByCategory(category)
  ).filter((item) =>
    [t(item.title), t(item.benefit), triggerText(intl, item.payload.triggerType)].some((label) =>
      label.toLocaleLowerCase(intl.locale).includes(query)
    )
  )
  const settings = useWorkspaceSettings()
  const assistant = settings?.publicWidgetConfig?.messenger?.assistant
  const quinnOn = Boolean(assistant?.enabled && assistant?.respond)

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
    >
      <DialogContent className="flex max-h-[90dvh] flex-col gap-0 overflow-hidden p-0 sm:max-w-[836px]">
        <DialogHeader className="shrink-0 border-b px-5 py-4 text-start sm:px-6 sm:py-5">
          <DialogDescription className="text-xs">
            {t({ id: 'automation.workflows.new', defaultMessage: 'New workflow' })}
          </DialogDescription>
          <DialogTitle className="pe-5 text-lg">
            {t(mode === 'scratch' ? M.triggerTitle : M.pickTemplate)}
          </DialogTitle>
        </DialogHeader>
        {mode === 'scratch' ? (
          <div className="overflow-y-auto p-4 sm:p-6">
            <TriggerChoices onCreate={onCreate} />
            <div className="mt-3 border-t pt-4">
              <TemplateShortcut onClick={() => setMode('templates')} />
            </div>
          </div>
        ) : (
          <>
            <div className="shrink-0 space-y-3 px-4 pt-4 sm:px-6 sm:pt-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="relative max-w-sm flex-1 basis-44">
                  <MagnifyingGlassIcon className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
                  <Input
                    type="search"
                    className="ps-9"
                    placeholder={t(M.findTemplate)}
                    aria-label={t(M.findTemplate)}
                    value={search}
                    onChange={(event) => setSearch(event.target.value)}
                  />
                </div>
                <Button size="sm" variant="outline" onClick={() => setMode('scratch')}>
                  <PencilSquareIcon className="size-4" />
                  {t(M.scratch)}
                </Button>
              </div>
              <nav
                className="flex items-center gap-1 overflow-x-auto pb-1"
                aria-label={t({
                  id: 'automation.templates.categories',
                  defaultMessage: 'Template categories',
                })}
              >
                {[{ key: 'all' as const, label: M.all }, ...WORKFLOW_TEMPLATE_CATEGORIES].map(
                  (c) => (
                    <button
                      key={c.key}
                      type="button"
                      aria-pressed={c.key === category}
                      className="shrink-0 rounded-md px-2.5 py-1.5 text-[13px] font-medium text-muted-foreground hover:bg-muted/60 hover:text-foreground aria-pressed:bg-muted aria-pressed:text-foreground"
                      onClick={() => setCategory(c.key)}
                    >
                      {t(c.label)}
                    </button>
                  )
                )}
              </nav>
            </div>
            <div
              key={category + query}
              className="grid min-h-0 grid-cols-1 content-start gap-3 overflow-y-auto px-4 pb-5 pt-2 sm:grid-cols-2 sm:px-6 md:grid-cols-3"
            >
              {templates.map((template) => (
                <TemplateCard
                  key={template.id}
                  template={template}
                  chips={templateGalleryChips(template, { quinnOn })}
                  onSelect={onSelect}
                />
              ))}
              {!templates.length && (
                <p
                  role="status"
                  className="col-span-full py-12 text-center text-sm text-muted-foreground"
                >
                  {t(M.empty)}
                </p>
              )}
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  )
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
        className="group flex flex-1 flex-col rounded-xl border bg-card p-4 text-start transition-colors hover:border-primary/50 hover:shadow-sm"
      >
        <span className="mb-3 flex w-full items-center justify-between">
          <span
            className={cn(
              'grid size-8 place-items-center rounded-lg',
              template.categories.includes('routing') ? STEP_TILE : 'bg-muted text-foreground/70'
            )}
          >
            {template.id === 'front-door-triage-bot' ? (
              <img alt="" src="/illustrations/workflow.svg" className="size-7" />
            ) : (
              <Icon className="size-[18px]" />
            )}
          </span>
          <ChevronRightIcon className="size-4 text-muted-foreground transition-colors group-hover:text-foreground rtl:-scale-x-100" />
        </span>
        <span className="text-sm font-semibold">{intl.formatMessage(template.title)}</span>
        <span className="mb-4 mt-1 text-[13px] leading-relaxed text-muted-foreground">
          {intl.formatMessage(template.benefit)}
        </span>
        <span className="mt-auto text-xs leading-relaxed text-muted-foreground">
          {chips
            .filter((c) => c.kind === 'trigger' || c.kind === 'class')
            .map((c) => intl.formatMessage(c.label, c.values))
            .join(' · ')}
          <span className="block text-foreground/80">
            {chips
              .filter((c) => c.kind !== 'trigger' && c.kind !== 'class')
              .map((c) => intl.formatMessage(c.label, c.values))
              .join(' · ')}
          </span>
        </span>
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
