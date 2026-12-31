/** The `show_reply_time` block editor: no configuration — the copy is fixed,
 *  office-hours-derived (reply-time-message.ts, server-side), so this is a
 *  preview of both variants rather than a form. */
import { useIntl } from 'react-intl'
import { BLOCK_EDITOR_MESSAGES as M } from './block-messages'
export function ReplyTimeEditor() {
  const intl = useIntl()
  return (
    <div className="space-y-3">
      <p className="text-xs text-muted-foreground">{intl.formatMessage(M.replyTimeHint)}</p>
      <div className="space-y-2 rounded-md border bg-muted/30 p-2.5 text-xs">
        <div className="flex items-start gap-1.5">
          <span className="mt-0.5 size-1.5 shrink-0 rounded-full bg-success" />
          <span>{intl.formatMessage(M.replyTimeOnline)}</span>
        </div>
        <div className="flex items-start gap-1.5">
          <span className="mt-0.5 size-1.5 shrink-0 rounded-full bg-muted-foreground/50" />
          <span>{intl.formatMessage(M.replyTimeAway)}</span>
        </div>
      </div>
    </div>
  )
}
