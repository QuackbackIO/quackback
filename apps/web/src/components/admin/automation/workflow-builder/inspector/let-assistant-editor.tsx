/**
 * The `let_assistant_answer` block editor. Runtime seam: action.executor.ts
 * invokes runAssistantTurnForConversation with `stepInstructions`.
 */
import { useIntl } from 'react-intl'
import { BLOCK_EDITOR_MESSAGES as M } from './block-messages'
import { Link } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { Textarea } from '@/components/ui/textarea'
import { Field } from './shared'
import { MAX_ASSISTANT_STEP_INSTRUCTIONS, type TreeStep } from '../../workflow-graph'
import { usePermission } from '@/lib/client/hooks/use-permission'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { settingsQueries } from '@/lib/client/queries/settings'
import { assistantWaitMinutes } from '@/lib/shared/workflows/abandoned-auto-close'
import { INLINE_LINK } from '@/components/admin/settings/inline-link'

export function LetAssistantAnswerEditor({
  step,
  onChange,
}: {
  step: Extract<TreeStep, { kind: 'let_assistant_answer' }>
  onChange: (step: TreeStep) => void
}) {
  const canAgent = usePermission(PERMISSIONS.AI_CUSTOMER_MANAGE)
  const autoClose = useQuery(settingsQueries.workflowAbandonedAutoClose())
  const escalateMinutes = assistantWaitMinutes(autoClose.data)
  const intl = useIntl()
  const agentSettings = intl.formatMessage(M.agentSettings)

  return (
    <div className="space-y-3">
      <p className="text-xs text-muted-foreground">
        {intl.formatMessage(M.assistantIntro, {
          minutes: escalateMinutes,
          link: () =>
            canAgent ? (
              <Link to="/admin/settings/ai/setup" className={INLINE_LINK}>
                {agentSettings}
              </Link>
            ) : (
              agentSettings
            ),
        })}
      </p>

      <Field label={intl.formatMessage(M.assistantInstructions)}>
        <Textarea
          value={step.instructions ?? ''}
          onChange={(e) => onChange({ ...step, instructions: e.target.value || undefined })}
          maxLength={MAX_ASSISTANT_STEP_INSTRUCTIONS}
          placeholder={intl.formatMessage(M.assistantPlaceholder)}
          className="min-h-20 text-sm"
        />
        <p className="text-[11px] text-muted-foreground">{intl.formatMessage(M.assistantHint)}</p>
      </Field>

      <p className="text-xs text-muted-foreground">{intl.formatMessage(M.assistantPaths)}</p>
    </div>
  )
}
