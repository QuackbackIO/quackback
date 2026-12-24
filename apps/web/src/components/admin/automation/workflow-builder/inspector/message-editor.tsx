/** The `message` block editor: just its rich-text body — the plainest of the
 *  8 conversational block kinds (Phase C, slice C-5). */
import { useIntl } from 'react-intl'
import { BLOCK_EDITOR_MESSAGES as M } from './block-messages'
import { BlockBodyField } from './block-body-field'
import type { TreeStep } from '../../workflow-graph'

export function MessageEditor({
  step,
  onChange,
}: {
  step: Extract<TreeStep, { kind: 'message' | 'send_ticket_form' }>
  onChange: (step: TreeStep) => void
}) {
  const intl = useIntl()
  return (
    <div className="space-y-3">
      <BlockBodyField body={step.body} onChange={(body) => onChange({ ...step, body })} />
      <p className="text-xs text-muted-foreground">
        {intl.formatMessage(step.kind === 'send_ticket_form' ? M.ticketFormHint : M.messageHint)}
      </p>
    </div>
  )
}
