import { useLayoutEffect, useRef, useState } from 'react'
import { useIntl } from 'react-intl'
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
  FunnelIcon,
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
import { TemplateIcon } from './workflow-template-icon'
import { WorkflowTemplatePreview } from './workflow-template-preview'
import { cn } from '@/lib/shared/utils'
import {
  WORKFLOW_TEMPLATE_CATEGORIES,
  findWorkflowTemplates,
  type WorkflowTemplate,
  type WorkflowTemplateCategory,
} from './workflow-templates'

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
  const [preview, setPreview] = useState<WorkflowTemplate | null>(null)
  const list = useRef<HTMLDivElement>(null)
  const searchField = useRef<HTMLInputElement>(null)
  const dialog = useRef<HTMLDivElement>(null)
  const origin = useRef<{ id: string; scrollTop: number } | null>(null)

  useLayoutEffect(() => {
    if (preview) {
      dialog.current?.focus({ preventScroll: true })
    } else if (origin.current && list.current) {
      const { scrollTop, id } = origin.current
      list.current.scrollTop = scrollTop
      list.current
        .querySelector<HTMLButtonElement>(`[data-template="${id}"]`)
        ?.focus({ preventScroll: true })
      origin.current = null
    }
  }, [preview])

  const templates = findWorkflowTemplates(intl, category, search)
  const categories = [{ key: 'all' as const, label: M.all }, ...WORKFLOW_TEMPLATE_CATEGORIES]
  const categoryLabel = t({
    id: 'automation.templates.categories',
    defaultMessage: 'Template categories',
  })

  return (
    <Dialog
      open
      onOpenChange={(open, details) => {
        if (open) return
        if (preview && details.reason === 'escape-key') {
          details.cancel()
          setPreview(null)
        } else onClose()
      }}
    >
      <DialogContent
        ref={dialog}
        initialFocus={(type) => (type === 'touch' ? dialog.current : (searchField.current ?? true))}
        className={cn(
          'flex max-h-[90dvh] flex-col gap-0 overflow-hidden p-0 transition-none max-sm:max-h-[calc(100dvh-1rem)] max-sm:max-w-[calc(100%-1rem)] [&>[data-slot=dialog-close]]:top-1.5 [&>[data-slot=dialog-close]]:end-1.5 [&>[data-slot=dialog-close]]:p-2.5',
          preview ? 'sm:max-w-[548px]' : 'sm:max-w-[min(836px,calc(100%-2rem))]',
          mode === 'templates' && !preview && 'h-[calc(100dvh-1rem)] sm:h-[min(90dvh,755px)]'
        )}
      >
        {preview ? (
          <WorkflowTemplatePreview
            template={preview}
            onBack={() => setPreview(null)}
            onCreate={() => onSelect(preview)}
          />
        ) : (
          <>
            <DialogHeader className="shrink-0 px-4 pt-4 pe-10 text-start sm:px-6 sm:pt-5 sm:pe-12">
              <DialogTitle className="text-lg">
                {t(mode === 'scratch' ? M.triggerTitle : M.pickTemplate)}
              </DialogTitle>
              <DialogDescription className="sr-only">
                {t({ id: 'automation.workflows.new', defaultMessage: 'New workflow' })}
              </DialogDescription>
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
                <div className="shrink-0 space-y-2 px-4 pb-2 pt-3 sm:px-6 sm:pt-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="relative w-full sm:max-w-sm sm:flex-1">
                      <MagnifyingGlassIcon className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
                      <Input
                        ref={searchField}
                        type="search"
                        className="ps-9"
                        placeholder={t(M.findTemplate)}
                        aria-label={t(M.findTemplate)}
                        value={search}
                        onChange={(event) => setSearch(event.target.value)}
                      />
                    </div>
                    <label className="relative max-w-full sm:hidden">
                      <FunnelIcon className="pointer-events-none absolute start-2 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
                      <select
                        aria-label={categoryLabel}
                        value={category}
                        onChange={(event) => setCategory(event.target.value as typeof category)}
                        className="h-9 max-w-full appearance-none rounded-md bg-muted ps-8 pe-7 text-[13px] font-medium"
                      >
                        {categories.map((c) => (
                          <option key={c.key} value={c.key}>
                            {t(c.label)}
                          </option>
                        ))}
                      </select>
                      <ChevronDownIcon className="pointer-events-none absolute end-2 top-1/2 size-3.5 -translate-y-1/2" />
                    </label>
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-auto min-h-8 whitespace-normal text-start"
                      onClick={() => setMode('scratch')}
                    >
                      <PencilSquareIcon className="size-4" />
                      {t(M.scratch)}
                    </Button>
                  </div>
                  <nav
                    className="hidden flex-wrap items-center gap-1 sm:flex"
                    aria-label={categoryLabel}
                  >
                    {categories.map((c) => (
                      <button
                        key={c.key}
                        type="button"
                        aria-pressed={c.key === category}
                        className="rounded-md px-2.5 py-1.5 text-[13px] font-medium text-muted-foreground hover:bg-muted/60 hover:text-foreground aria-pressed:bg-muted aria-pressed:text-foreground"
                        onClick={() => setCategory(c.key)}
                      >
                        {t(c.label)}
                      </button>
                    ))}
                  </nav>
                </div>
                <div
                  ref={list}
                  key={category + search}
                  className="grid min-h-0 grid-cols-1 content-start gap-2 overflow-y-auto overscroll-contain px-4 pb-5 pt-1 sm:grid-cols-2 sm:gap-3 sm:px-6"
                >
                  {templates.map((template) => (
                    <button
                      type="button"
                      key={template.id}
                      data-template={template.id}
                      onClick={() => {
                        origin.current = {
                          id: template.id,
                          scrollTop: list.current?.scrollTop ?? 0,
                        }
                        setPreview(template)
                      }}
                      className="group flex items-start gap-3 rounded-xl border bg-card p-3 text-start transition-colors hover:border-foreground/30 hover:bg-muted/30 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring sm:p-3.5"
                    >
                      <TemplateIcon name={template.icon} />
                      <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                        <span className="block text-sm font-semibold">{t(template.title)}</span>
                        <span className="mt-0.5 block text-[13px] leading-5 text-muted-foreground">
                          {t(template.benefit)}
                        </span>
                      </span>
                      <ChevronRightIcon className="mt-0.5 size-4 shrink-0 text-muted-foreground/60 transition-colors group-hover:text-foreground rtl:-scale-x-100" />
                    </button>
                  ))}
                  {!templates.length && (
                    <div className="col-span-full space-y-3 py-10 text-center text-sm text-muted-foreground">
                      <p role="status">{t(M.empty)}</p>
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => {
                          setSearch('')
                          setCategory('all')
                          searchField.current?.focus()
                        }}
                      >
                        {t(M.clear)}
                      </Button>
                    </div>
                  )}
                </div>
              </>
            )}
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}
