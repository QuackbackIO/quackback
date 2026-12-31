import { useState } from 'react'
import { useIntl, type MessageDescriptor } from 'react-intl'
import { ArrowLeftIcon, ClockIcon, ArrowTurnDownRightIcon } from '@heroicons/react/24/outline'
import { BoltIcon, PlayIcon, AdjustmentsHorizontalIcon } from '@heroicons/react/24/solid'
import { Button } from '@/components/ui/button'
import { DialogTitle } from '@/components/ui/dialog'
import { useWorkspaceSettings } from '@/lib/client/hooks/use-root-context'
import { CSAT_FACES } from '@/lib/shared/db-types'
import { cn } from '@/lib/shared/utils'
import { interpolate } from '@/lib/shared/workflows/interpolate'
import { blockBodyPreview, type BlockBody } from './workflow-graph'
import { workflowMessages as M } from './workflow-messages'
import { TemplateIcon } from './workflow-template-icon'
import { usesAiAgent, type WorkflowTemplate } from './workflow-templates'

const outcomes: Record<string, MessageDescriptor> = {
  bug: {
    id: 'admin.automation.pathPreview.collect',
    defaultMessage: 'Create a ticket, raise the priority and assign the conversation to a team.',
  },
  product: {
    id: 'admin.automation.pathPreview.answer',
    defaultMessage: 'Let the AI Agent answer. Route handoffs by issue type.',
  },
  sales: {
    id: 'admin.automation.pathPreview.contact',
    defaultMessage: 'Ask for an email address, add a tag and assign the conversation to sales.',
  },
  billing: {
    id: 'admin.automation.pathPreview.route',
    defaultMessage: 'Assign a team, apply an SLA policy and show the expected reply time.',
  },
}

// Show the text and button labels the draft will actually contain. Workflow
// content can have a different language from the admin's interface.
function CustomerExample({ template }: { template: WorkflowTemplate }) {
  const intl = useIntl()
  const [reply, setReply] = useState<string>()
  const { nodes, edges } = template.payload.graph
  const message = nodes.find((node) => node.type === 'message' || node.type === 'request_csat')
  if (!message) return null

  const menu = nodes.find((node) => node.type === 'reply_buttons')
  const email =
    template.id === 'after-hours-front-door'
      ? nodes.find((node) => node.type === 'collect_data')
      : undefined
  const sample = (body: BlockBody) => interpolate(blockBodyPreview(intl, body, 240), {})
  const bubble = 'w-fit rounded-lg border bg-background px-3 py-2 leading-5'
  return (
    <section className="mt-4">
      <div className="space-y-2 rounded-xl bg-muted/65 p-3.5">
        <h3 className="text-xs font-medium text-muted-foreground">
          {intl.formatMessage(M.previewMessage)}
        </h3>
        <div dir="auto" className={bubble}>
          {sample(message.body)}
          {message.type === 'request_csat' && (
            <div className="mt-1 flex gap-2 text-lg" aria-hidden="true">
              {CSAT_FACES.map((face) => (
                <span key={face}>{face}</span>
              ))}
            </div>
          )}
        </div>
        {email && (
          <>
            <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <ClockIcon className="size-3.5 shrink-0" />
              {intl.formatMessage(M.replyTime)}
            </p>
            <p className="pt-1 text-xs font-medium text-muted-foreground">
              {intl.formatMessage(M.emptyEmail)}
            </p>
            <p dir="auto" className={bubble}>
              {sample(email.body)}
            </p>
          </>
        )}
        {menu && (
          <>
            <p dir="auto" className={bubble}>
              {sample(menu.body)}
            </p>
            <div className="flex flex-wrap gap-1.5">
              {menu.options.map(({ key, label }) => (
                <button
                  key={key}
                  type="button"
                  className="rounded-full border bg-background px-3 py-2 text-xs font-medium transition-colors hover:border-foreground/40 aria-pressed:border-primary aria-pressed:bg-primary aria-pressed:text-primary-foreground sm:py-1.5"
                  aria-pressed={reply === key}
                  onClick={() => setReply(key)}
                >
                  {label}
                </button>
              ))}
            </div>
          </>
        )}
      </div>
      {menu && (
        // Size the result to the longest path, including in translation. The
        // centered dialog and the buttons stay still while comparing replies.
        <div className="mt-3 grid" role="status" aria-atomic="true">
          {!reply && (
            <p className="col-start-1 row-start-1 flex items-start gap-2 text-muted-foreground">
              <ArrowTurnDownRightIcon className="mt-0.5 size-4 shrink-0 rtl:-scale-x-100" />
              {intl.formatMessage(M.previewTry)}
            </p>
          )}
          {menu.options.map(({ key }) => {
            const edge = edges.find((e) => e.from === menu.id && e.branch === key)
            const question = nodes.find((node) => node.id === edge?.to)
            return (
              <div
                key={key}
                aria-hidden={reply !== key}
                className={cn('col-start-1 row-start-1 space-y-1.5', reply !== key && 'invisible')}
              >
                {question?.type === 'collect_data' && (
                  <p dir="auto" className={bubble}>
                    {sample(question.body)}
                  </p>
                )}
                <p className="text-xs font-medium text-muted-foreground">
                  {intl.formatMessage(M.previewNext)}
                </p>
                {outcomes[key] && <p>{intl.formatMessage(outcomes[key])}</p>}
              </div>
            )
          })}
        </div>
      )}
    </section>
  )
}

export function WorkflowTemplatePreview({
  template,
  onBack,
  onCreate,
}: {
  template: WorkflowTemplate
  onBack: () => void
  onCreate: () => void
}) {
  const { formatMessage: t } = useIntl()
  const { preview } = template
  const assistant = useWorkspaceSettings()?.publicWidgetConfig?.messenger?.assistant
  const needsAgent = usesAiAgent(template) && !(assistant?.enabled && assistant.respond)

  return (
    <>
      <div className="flex shrink-0 items-center px-3 py-2 pe-10 sm:px-4 sm:pe-10">
        <Button
          type="button"
          size="sm"
          variant="ghost"
          onClick={onBack}
          className="text-muted-foreground"
        >
          <ArrowLeftIcon className="size-4 rtl:-scale-x-100" />
          {t(M.previewBack)}
        </Button>
      </div>
      <div className="min-h-0 overflow-y-auto px-5 pb-5 text-[13px] leading-5 [overflow-wrap:anywhere] sm:px-6 sm:pb-6">
        <div className="flex items-center gap-3 py-2">
          <TemplateIcon name={template.icon} />
          <DialogTitle className="text-lg leading-snug">{t(template.title)}</DialogTitle>
        </div>
        <dl className="mt-4 space-y-4">
          <div className="relative ps-9">
            <dt className="font-medium">
              <span className="absolute start-0 top-0 grid size-6 place-items-center rounded-md bg-muted">
                <BoltIcon className="size-3.5" />
              </span>
              {t(M.previewWhen)}
            </dt>
            <dd className="mt-0.5 text-muted-foreground">{t(preview.when)}</dd>
          </div>
          <div className="relative ps-9">
            <dt className="font-medium">
              <span className="absolute start-0 top-0 grid size-6 place-items-center rounded-md bg-muted">
                <PlayIcon className="size-3.5" />
              </span>
              {t(M.previewThen)}
            </dt>
            <dd className="mt-0.5 text-muted-foreground">{t(preview.then)}</dd>
          </div>
          {(preview.setup || needsAgent) && (
            <div className="relative ps-9">
              <dt className="font-medium">
                <span className="absolute start-0 top-0 grid size-6 place-items-center rounded-md bg-muted">
                  <AdjustmentsHorizontalIcon className="size-4" />
                </span>
                {t(M.previewSetup)}
              </dt>
              <dd className="mt-0.5 text-muted-foreground">
                {preview.setup && t(preview.setup)} {needsAgent && t(M.previewAgent)}
              </dd>
            </div>
          )}
        </dl>
        <CustomerExample template={template} />
      </div>
      <div className="flex shrink-0 flex-col items-center justify-between gap-2 border-t px-5 py-3 sm:flex-row sm:gap-4 sm:px-6 sm:py-4">
        <p className="text-xs text-muted-foreground">{t(M.previewNote)}</p>
        <Button type="button" className="w-full sm:w-auto" onClick={onCreate}>
          {t(M.previewCreate)}
        </Button>
      </div>
    </>
  )
}
