import type { IntlShape } from 'react-intl'
import { toast } from 'sonner'
import { errorText } from '@/lib/client/error-text'
import type { WorkflowDTO } from '@/lib/server/functions/workflows'
import { STEP_ISSUE_MESSAGES as issue } from './workflow-graph'
import { workflowMessages as M } from './workflow-messages'
import { workflowStatusLabels } from './workflow-status-badge'

// The translated setup refusal is generic. Use the editor's specific choice instead.
const choices = {
  assign_team: issue.chooseTeam,
  apply_sla: issue.chooseSla,
  add_tag: issue.chooseTagToAdd,
  remove_tag: issue.chooseTagToRemove,
  attribute: issue.chooseAttribute,
}

export function showResumeWarning(intl: IntlShape, workflow: WorkflowDTO, open: () => void) {
  const warning = workflow.resumeWarning
  if (!warning) return
  const description =
    warning.code === 'WORKFLOW_SETUP_REQUIRED' && intl.locale.split('-')[0] !== 'en'
      ? intl.formatMessage(choices[warning.choice])
      : errorText(warning, warning.message)
  toast.warning(`${workflow.name} · ${intl.formatMessage(workflowStatusLabels.live)}`, {
    description,
    duration: 10000,
    action: { label: intl.formatMessage(M.resolve), onClick: open },
  })
}
