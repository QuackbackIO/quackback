/**
 * The rich-text prompt body every conversational block kind authors (Phase C,
 * slice C-5) — message, reply_buttons, collect_data, collect_reply, and
 * request_csat all embed this the same way, per the brief's "message editor
 * embeds the existing rich-text editor component". Adds one thing beyond a
 * bare RichTextEditor: an insert-variable menu fed by
 * WORKFLOW_VARIABLE_CATALOGUE, so an admin never has to hand-type
 * `{first_name|there}` token syntax. The fallback text after `|` is just
 * ordinary rich text once inserted — no separate widget, the admin edits it
 * in place.
 */
import { useIntl } from 'react-intl'
import { BLOCK_EDITOR_MESSAGES as M } from './block-messages'
import type { JSONContent } from '@tiptap/react'
import { PlusIcon } from '@heroicons/react/24/outline'
import { Button } from '@/components/ui/button'
import { RichTextEditor } from '@/components/ui/rich-text-editor'
import { insertVariableToken, type BlockBody } from '../../workflow-graph'
import { Field } from './shared'
import { VariableInsertMenu } from './variable-insert-menu'

export function BlockBodyField({
  label,
  body,
  onChange,
  placeholder,
}: {
  label?: string
  body: BlockBody
  onChange: (body: BlockBody) => void
  placeholder?: string
}) {
  const intl = useIntl()
  return (
    <Field label={label ?? intl.formatMessage(M.message)}>
      <div className="space-y-1.5">
        <div className="rounded-md border">
          <RichTextEditor
            value={body as unknown as JSONContent}
            onDocumentChange={(document) => onChange(document.json() as unknown as BlockBody)}
            placeholder={placeholder ?? intl.formatMessage(M.writeMessage)}
            minHeight="72px"
            borderless
            toolbarPosition="bottom"
            features={{ emojiPicker: true, slashMenu: false, bubbleMenu: true }}
          />
        </div>
        <div className="flex items-center justify-between gap-2">
          <VariableInsertMenu
            align="start"
            onInsert={(key) => onChange(insertVariableToken(body, key))}
            trigger={
              <Button type="button" variant="ghost" size="sm" className="h-7 px-2 text-xs">
                <PlusIcon className="size-3.5" /> {intl.formatMessage(M.insertVariable)}
              </Button>
            }
          />
        </div>
        <p className="text-[11px] text-muted-foreground">
          {intl.formatMessage(M.variablesHint, {
            example: '{token|fallback}',
            code: (chunks) => <code className="font-mono">{chunks}</code>,
          })}
        </p>
      </div>
    </Field>
  )
}
