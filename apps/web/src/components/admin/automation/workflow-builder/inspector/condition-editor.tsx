/**
 * The condition step's rule editor. A thin, backward-compatible name over
 * RuleGroupBuilder (rule-group-builder.tsx) — the shared implementation also
 * consumed by branch paths (branch-editor.tsx, via this same component) and
 * the trigger's Audience section (trigger-editor.tsx, using
 * RuleGroupBuilder directly). See rule-group-builder.tsx's module doc for
 * the full rule-group / OR-of-groups contract.
 */
import { useIntl } from 'react-intl'
import { editorMessages as M } from '../editor-messages'
import {
  conditionReferencesMessageField,
  MESSAGE_CARRYING_TRIGGER_TYPES,
  triggerText,
} from '../../workflow-graph'
import { RuleGroupBuilder } from './rule-group-builder'
import type { GraphCondition } from '../../workflow-graph'

export function ConditionEditor({
  subject,
  triggerType,
  requireCondition = false,
  condition,
  onChange,
}: {
  subject: string
  triggerType?: string
  requireCondition?: boolean
  condition: GraphCondition
  onChange: (condition: GraphCondition) => void
}) {
  const intl = useIntl()
  const noMessage =
    triggerType &&
    !(MESSAGE_CARRYING_TRIGGER_TYPES as readonly string[]).includes(triggerType) &&
    conditionReferencesMessageField(condition)
  return (
    <>
      <RuleGroupBuilder
        triggerType={triggerType}
        subject={subject}
        condition={condition}
        onChange={onChange}
        requireCondition={requireCondition}
      />
      {noMessage && triggerType && (
        <p role="status" className="mt-2 text-xs text-warning">
          {intl.formatMessage(M.noMessage, { trigger: triggerText(intl, triggerType) })}
        </p>
      )}
    </>
  )
}
