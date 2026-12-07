/**
 * The `collect_data` block editor: an attribute-definition picker filtered to
 * the fieldTypes the runtime actually supports (COLLECT_FIELD_TYPES —
 * text/number/select/date; multi_select and checkbox have no collect_data
 * equivalent, see workflow.schemas.ts), a required toggle, and the prompt
 * body. Picking an attribute snapshots its fieldType (and, for select, its
 * options) onto the step so a later definition edit can't retroactively
 * change what the customer was asked — same "snapshot, not a live join"
 * rationale as WorkflowBlockAttributeOption's own doc comment.
 */
import { useIntl, type MessageDescriptor } from 'react-intl'
import { BLOCK_EDITOR_MESSAGES as M } from './block-messages'
import { useId } from 'react'
import { Switch } from '@/components/ui/switch'
import { SettingRow } from '@/components/admin/settings/setting-row'
import { useWorkflowEntities } from '../entities'
import { BlockBodyField } from './block-body-field'
import { EntitySelect, Field } from './shared'
import {
  COLLECT_FIELD_TYPES,
  isNeedsSetupRef,
  type TreeStep,
  type CollectFieldType,
} from '../../workflow-graph'

export function CollectDataEditor({
  step,
  onChange,
}: {
  step: Extract<TreeStep, { kind: 'collect_data' }>
  onChange: (step: TreeStep) => void
}) {
  const { attributes } = useWorkflowEntities()
  const intl = useIntl()
  const t = (message: MessageDescriptor) => intl.formatMessage(message)
  const requiredId = useId()
  // The type predicate (not just a boolean filter) narrows fieldType to
  // CollectFieldType here, so every reader below (onChange, the JSX) gets it
  // for free instead of re-deriving it from the wider AttributeFieldType.
  const supported = attributes.filter((d): d is typeof d & { fieldType: CollectFieldType } =>
    (COLLECT_FIELD_TYPES as readonly string[]).includes(d.fieldType)
  )
  const selectedDef = supported.find((d) => d.key === step.attributeKey)

  return (
    <div className="space-y-3">
      <BlockBodyField
        label={t(M.prompt)}
        body={step.body}
        onChange={(body) => onChange({ ...step, body })}
        placeholder={t(M.orderNumber)}
      />

      <Field label={t(M.attribute)}>
        <EntitySelect
          value={step.attributeKey}
          placeholder={t(M.chooseAttribute)}
          items={supported.map((d) => ({ id: d.key, name: d.label }))}
          onChange={(attributeKey) => {
            const def = supported.find((d) => d.key === attributeKey)
            onChange({
              ...step,
              attributeKey,
              fieldType: def?.fieldType ?? 'text',
              options:
                def?.fieldType === 'select'
                  ? (def.options ?? []).map((o) => ({ id: o.id, label: o.label }))
                  : undefined,
            })
          }}
        />
        {step.attributeKey && !isNeedsSetupRef(step.attributeKey) && !selectedDef && (
          <p className="mt-1 text-[11px] text-warning">{t(M.unsupportedAttribute)}</p>
        )}
        {supported.length === 0 && (
          <p className="mt-1 text-[11px] text-muted-foreground">{t(M.noCollectAttributes)}</p>
        )}
      </Field>

      <SettingRow
        label={t(M.required)}
        description={t(M.requiredHint)}
        htmlFor={requiredId}
        className="py-2"
        control={
          <Switch
            id={requiredId}
            checked={step.required}
            onCheckedChange={(required) => onChange({ ...step, required })}
          />
        }
      />
    </div>
  )
}
