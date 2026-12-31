import { BoltIcon } from '@heroicons/react/24/outline'
import { useIntl } from 'react-intl'
import { ConfirmDialog } from '@/components/shared/confirm-dialog'
import { isStatusTriggerType } from '@/lib/shared/workflow-trigger-types'
import { resolveConditionField, triggerText } from './workflow-graph'
import { workflowMessages as M } from './workflow-messages'

const actions = {
  activate: { title: M.confirmLive, hint: M.liveHint, label: M.setLive },
  publish: { title: M.confirmPublish, hint: M.publishHint, label: M.publish },
  pause: { title: M.confirmPause, hint: M.pauseHint, label: M.pause },
}

interface WorkflowStatusDialogProps {
  action: keyof typeof actions
  workflow: {
    name: string
    triggerType: string
    triggerSettings: Record<string, unknown>
  }
  disabled?: boolean
  onClose: () => void
  onConfirm: () => void
}

/** A decision about one workflow. Keep paths and customer-facing content on the canvas. */
export function WorkflowStatusDialog({
  action,
  workflow: { name, triggerType, triggerSettings },
  disabled,
  onClose,
  onConfirm,
}: WorkflowStatusDialogProps) {
  const intl = useIntl()
  const t = intl.formatMessage
  const { title, hint, label } = actions[action]
  const { channels } = triggerSettings
  const channelLabels =
    !isStatusTriggerType(triggerType) && Array.isArray(channels)
      ? resolveConditionField(intl, 'conversation.channel')
          .options?.filter((option) => channels.includes(option.value))
          .map((option) => option.label)
      : undefined

  return (
    <ConfirmDialog
      open
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
      title={t(title)}
      description={
        <>
          <div className="my-4 flex items-center justify-center gap-3 text-start sm:justify-start">
            <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-warning/10 text-warning">
              <BoltIcon className="size-5" aria-hidden />
            </span>
            <div className="min-w-0">
              <bdi className="block font-medium text-foreground">{name}</bdi>
              <span className="text-[13px]">
                {triggerText(intl, triggerType, triggerSettings)}
                {!!channelLabels?.length && <> · {channelLabels.join(', ')}</>}
              </span>
            </div>
          </div>
          <p>{t(hint)}</p>
        </>
      }
      confirmLabel={t(label)}
      confirmDisabled={disabled}
      onConfirm={onConfirm}
    />
  )
}
