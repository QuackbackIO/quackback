/** The wait step editor, ported unchanged from the old popover version. The
 *  amount+unit input itself is DurationInput (shared.tsx), shared with the
 *  snooze action's relative-duration mode (action-editor.tsx) so the two pick
 *  the same way. */
import { useIntl } from 'react-intl'
import { BLOCK_EDITOR_MESSAGES as M } from './block-messages'
import { Field, DurationInput } from './shared'

export function WaitEditor({
  seconds,
  onChange,
}: {
  seconds: number
  onChange: (seconds: number) => void
}) {
  const intl = useIntl()
  return (
    <div className="space-y-2">
      <Field label={intl.formatMessage(M.waitFor)}>
        <DurationInput seconds={seconds} onChange={onChange} />
      </Field>
      <p className="text-xs text-muted-foreground">{intl.formatMessage(M.waitHint)}</p>
    </div>
  )
}
