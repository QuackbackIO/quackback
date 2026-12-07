/**
 * The `collect_reply` block editor: prompt body + an attribute picker. Unlike
 * collect_data (a typed field with its own control), collect_reply just saves
 * the customer's next free-text message verbatim — workflow.schemas.ts's
 * node has no fieldType at all — so the picker is restricted to `text`
 * attributes client-side (writing a raw reply into a number/select/date slot
 * would never validate at the attribute writer).
 */
import { useIntl } from 'react-intl'
import { BLOCK_EDITOR_MESSAGES as M } from './block-messages'
import { useWorkflowEntities } from '../entities'
import { BlockBodyField } from './block-body-field'
import { EntitySelect, Field } from './shared'
import type { TreeStep } from '../../workflow-graph'

export function CollectReplyEditor({
  step,
  onChange,
}: {
  step: Extract<TreeStep, { kind: 'collect_reply' }>
  onChange: (step: TreeStep) => void
}) {
  const intl = useIntl()
  const { attributes } = useWorkflowEntities()
  const textAttributes = attributes.filter((d) => d.fieldType === 'text')

  return (
    <div className="space-y-3">
      <BlockBodyField
        label={intl.formatMessage(M.prompt)}
        body={step.body}
        onChange={(body) => onChange({ ...step, body })}
        placeholder={intl.formatMessage(M.anythingElse)}
      />

      <Field label={intl.formatMessage(M.saveReplyTo)}>
        <EntitySelect
          value={step.attributeKey}
          placeholder={intl.formatMessage(M.chooseTextAttribute)}
          items={textAttributes.map((d) => ({ id: d.key, name: d.label }))}
          onChange={(attributeKey) => onChange({ ...step, attributeKey })}
        />
        {textAttributes.length === 0 && (
          <p className="mt-1 text-[11px] text-muted-foreground">
            {intl.formatMessage(M.noTextAttributes)}
          </p>
        )}
      </Field>

      <p className="text-xs text-muted-foreground">{intl.formatMessage(M.collectReplyHint)}</p>
    </div>
  )
}
