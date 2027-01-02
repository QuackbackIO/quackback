/**
 * RuleGroupBuilder: the shared rule-group editor behind the condition step
 * (condition-editor.tsx), branch paths (branch-editor.tsx, via
 * condition-editor.tsx), and the trigger's Audience section
 * (trigger-editor.tsx) — support platform §4.6 audience targeting / shared
 * rule-group builder.
 *
 * Renders the flat "all/any of these rules" shape unchanged from the old
 * popover editor (rows of property·operator·value; the mode selector only
 * appears once there's more than one rule) PLUS, one level up, multiple such
 * groups combined with OR ("Add group"): the stored `any: [ {all:[...]},
 * {any:[...]}, ... ]` shape a 2-level condition needs (see
 * workflow-graph.ts's conditionToGroupDraft/groupsToCondition for the exact
 * decode/encode rules). A single group round-trips through the SAME flat
 * shape the one-level editor always wrote — RuleGroupBuilder only ADDS the
 * OR-of-groups capability, it never changes what a plain single-group
 * condition looks like on disk.
 *
 * Depth-capped at exactly those two levels: a stored condition nesting
 * further (a group inside a group, an AND of groups, ...) degrades to a
 * read-only notice, same "stays editable only via JSON mode" contract the
 * old editor already had for any condition it couldn't show — nothing is
 * ever silently dropped.
 *
 * The property picker is organized by entity group (Conversation / Message /
 * Person / Availability from the static catalogue, plus the live
 * Conversation attribute / User attribute / Company attribute registries)
 * via workflow-graph.ts's STATIC_CONDITION_FIELD_GROUPS.
 */
import { isDateOperator } from '@/lib/shared/conversation/date-rules'
import { DateRuleInput, dateRuleDefault } from '@/components/admin/conversation/date-rule-input'
import { InboundAddressPicker } from './inbound-address-picker'
import { useRef, useState, type ComponentProps } from 'react'
import { useIntl } from 'react-intl'
import { RULE_MESSAGES as R } from './messages'
import { PlusIcon, SparklesIcon, XMarkIcon } from '@heroicons/react/24/outline'
import { cn } from '@/lib/shared/utils'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import {
  AttributeValueInput,
  type AttributeInputValue,
} from '@/components/admin/conversation/attribute-value-input'
import type { ConditionAttribute } from '../condition-attributes'
import { editorMessages as M } from '../editor-messages'
import { useWorkflowEntities } from '../entities'
import {
  OPERATORS_BY_KIND,
  STATIC_CONDITION_FIELD_GROUPS,
  VALUELESS_OPERATORS,
  attributeFieldForKey,
  attributeKeyFromField,
  personAttributeFieldForKey,
  personAttributeKeyFromField,
  companyAttributeFieldForKey,
  companyAttributeKeyFromField,
  conditionToGroupDraft,
  groupsToCondition,
  defaultRule,
  isAttributeField,
  isPersonAttributeField,
  isCompanyAttributeField,
  resolveConditionField,
  OPERATOR_MESSAGES,
  CONDITION_FIELD_GROUP_MESSAGES,
  CONDITION_FIELD_MESSAGES,
  type AttributeFieldDef,
  type PersonCompanyAttributeFieldDef,
  type PersonCompanyAttributeType,
  type ConditionField,
  dateDraftValue,
  type ConditionOperator,
  type ConditionRuleDraft,
  type RuleGroupDraft,
  type GraphCondition,
} from '../../workflow-graph'

function AiFieldBadge() {
  const intl = useIntl()
  return (
    <span
      aria-label={intl.formatMessage({ id: 'automation.condition.aiBadge', defaultMessage: 'AI' })}
      className="inline-flex items-center gap-0.5 rounded-md bg-primary/10 px-1.5 py-0.5 text-[11px] font-medium text-primary"
    >
      <SparklesIcon className="size-2.5" aria-hidden />
      {intl.formatMessage({ id: 'automation.condition.aiBadge', defaultMessage: 'AI' })}
    </span>
  )
}

export function RuleGroupBuilder({
  subject,
  triggerType,
  condition,
  onChange,
  advancedFallback,
  requireCondition = false,
}: {
  subject: string
  triggerType?: string
  condition: GraphCondition
  onChange: (condition: GraphCondition) => void
  /** Message shown in place of the editor for a condition too deep to
   *  render (see the module doc). Callers with no JSON-mode escape hatch
   *  of their own (the trigger's Audience section) pass their own wording. */
  advancedFallback?: string
  /** Empty audience filters allow everyone. A branch rule must be chosen. */
  requireCondition?: boolean
}) {
  const intl = useIntl()
  const { conditionAttributes, personAttributes, companyAttributes, labels } = useWorkflowEntities()
  const attributeFieldDefs = labels.attributes ?? new Map<string, AttributeFieldDef>()
  const personAttributeFieldDefs =
    labels.personAttributes ?? new Map<string, PersonCompanyAttributeFieldDef>()
  const companyAttributeFieldDefs =
    labels.companyAttributes ?? new Map<string, PersonCompanyAttributeFieldDef>()
  const teams = labels.teams ?? new Map<string, string>()
  const ticketTypes = labels.ticketTypes ?? new Map<string, string>()
  const draft = conditionToGroupDraft(condition)

  if (draft.kind === 'advanced') {
    return (
      <p className="text-xs text-muted-foreground">
        {advancedFallback ?? intl.formatMessage(R.advancedFallback)}
      </p>
    )
  }

  const commitGroups = (groups: RuleGroupDraft[]) =>
    onChange(
      groupsToCondition(
        groups,
        attributeFieldDefs,
        personAttributeFieldDefs,
        companyAttributeFieldDefs
      )
    )
  const updateGroup = (index: number, group: RuleGroupDraft) =>
    commitGroups(draft.groups.map((g, i) => (i === index ? group : g)))
  const removeGroup = (index: number) => {
    if (draft.groups.length <= 1) return
    commitGroups(draft.groups.filter((_, i) => i !== index))
  }
  const fields = {
    triggerType,
    attributeFieldDefs,
    personAttributeFieldDefs,
    companyAttributeFieldDefs,
    attributeItems: conditionAttributes,
    personAttributeItems: personAttributes,
    companyAttributeItems: companyAttributes,
    teams,
    ticketTypes,
  }
  const blank = requireCondition && draft.groups.length === 1 && draft.groups[0]?.rules.length === 0

  return (
    <div className="space-y-2">
      {draft.groups.map((group, i) => (
        <div key={i}>
          {i > 0 && (
            <div className="flex items-center gap-1.5 py-1 text-[11px] font-medium text-muted-foreground">
              <span className="h-px flex-1 bg-border" />
              {intl.formatMessage(R.or)}
              <span className="h-px flex-1 bg-border" />
            </div>
          )}
          <RuleGroup
            subject={subject}
            group={group}
            blank={blank}
            fields={fields}
            removable={draft.groups.length > 1}
            onChange={(g) => updateGroup(i, g)}
            onRemoveGroup={() => removeGroup(i)}
          />
        </div>
      ))}

      {!blank && (
        <AddRule
          fields={fields}
          label={intl.formatMessage(R.addGroup)}
          onPick={(rule) => commitGroups([...draft.groups, { mode: 'all', rules: [rule] }])}
        />
      )}
    </div>
  )
}

function RuleGroup({
  subject,
  blank,
  group,
  fields,
  removable,
  onChange,
  onRemoveGroup,
}: {
  subject: string
  blank: boolean
  group: RuleGroupDraft
  fields: RuleFields
  removable: boolean
  onChange: (group: RuleGroupDraft) => void
  onRemoveGroup: () => void
}) {
  const intl = useIntl()
  const updateRule = (index: number, rule: ConditionRuleDraft) =>
    onChange({ ...group, rules: group.rules.map((r, i) => (i === index ? rule : r)) })

  return (
    <div className={cn('space-y-2', removable && 'rounded-md border p-2')}>
      <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <span>{subject}</span>
        {group.rules.length > 1 && (
          <>
            <Select
              value={group.mode}
              onValueChange={(mode) => onChange({ ...group, mode: mode as 'all' | 'any' })}
            >
              <SelectTrigger size="xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">{intl.formatMessage(R.all)}</SelectItem>
                <SelectItem value="any">{intl.formatMessage(R.any)}</SelectItem>
              </SelectContent>
            </Select>
            <span>{intl.formatMessage(R.ofTheseMatch)}</span>
          </>
        )}
        {removable && (
          <button
            type="button"
            aria-label={intl.formatMessage(R.removeGroup)}
            onClick={onRemoveGroup}
            className="ms-auto rounded-md p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-destructive"
          >
            <XMarkIcon className="size-3.5" />
          </button>
        )}
      </div>

      {(blank ? [defaultRule()] : group.rules).map((rule, i) => (
        <RuleRow
          key={i}
          blank={blank}
          rule={rule}
          {...fields}
          onChange={(r) => (blank ? onChange({ ...group, rules: [r] }) : updateRule(i, r))}
          onRemove={() => onChange({ ...group, rules: group.rules.filter((_, j) => j !== i) })}
        />
      ))}

      {!blank &&
        group.rules.length === 0 &&
        (removable ? (
          // One of several OR'd groups: an emptied group is dropped on save
          // (workflow-graph.ts's groupsToCondition), not treated as "matches
          // everything" — that would silently override the other groups.
          <p className="text-xs text-muted-foreground">{intl.formatMessage(R.emptyGroup)}</p>
        ) : (
          <p className="text-xs text-muted-foreground">{intl.formatMessage(R.noRules)}</p>
        ))}

      {!blank && (
        <AddRule
          fields={fields}
          label={intl.formatMessage(R.addRule)}
          onPick={(rule) => onChange({ ...group, rules: [...group.rules, rule] })}
        />
      )}
    </div>
  )
}

type RuleFields = Omit<
  ComponentProps<typeof RuleRow>,
  'blank' | 'rule' | 'onChange' | 'onRemove' | 'onDismiss'
>

/** Open a field picker before committing anything. Closing it must not
 * silently save an "Open" filter or an unconditional OR group. */
function AddRule({
  fields,
  label,
  onPick,
}: {
  fields: RuleFields
  label: string
  onPick: (rule: ConditionRuleDraft) => void
}) {
  const [picking, setPicking] = useState(false)
  const button = useRef<HTMLButtonElement>(null)
  const dismiss = () => {
    setPicking(false)
    requestAnimationFrame(() => button.current?.focus())
  }
  if (picking)
    return (
      <RuleRow
        {...fields}
        blank
        rule={defaultRule()}
        onChange={(rule) => {
          onPick(rule)
          dismiss()
        }}
        onDismiss={dismiss}
      />
    )
  return (
    <Button
      ref={button}
      type="button"
      variant="ghost"
      size="sm"
      className="h-7 px-2 text-xs"
      onClick={() => setPicking(true)}
    >
      <PlusIcon className="size-3.5" /> {label}
    </Button>
  )
}

function RuleRow({
  triggerType,
  onDismiss,
  rule,
  blank,
  attributeFieldDefs,
  personAttributeFieldDefs,
  companyAttributeFieldDefs,
  attributeItems,
  personAttributeItems,
  companyAttributeItems,
  teams,
  ticketTypes,
  onChange,
  onRemove,
}: {
  triggerType?: string
  rule: ConditionRuleDraft
  blank: boolean
  attributeFieldDefs: ReadonlyMap<string, AttributeFieldDef>
  personAttributeFieldDefs: ReadonlyMap<string, PersonCompanyAttributeFieldDef>
  companyAttributeFieldDefs: ReadonlyMap<string, PersonCompanyAttributeFieldDef>
  attributeItems: ConditionAttribute[]
  personAttributeItems: PersonCompanyAttributeFieldDef[]
  companyAttributeItems: PersonCompanyAttributeFieldDef[]
  teams: ReadonlyMap<string, string>
  ticketTypes: ReadonlyMap<string, string>
  onChange: (rule: ConditionRuleDraft) => void
  onDismiss?: () => void
  onRemove?: () => void
}) {
  const intl = useIntl()
  const meta = resolveConditionField(
    intl,
    rule.field,
    attributeFieldDefs,
    teams,
    personAttributeFieldDefs,
    companyAttributeFieldDefs,
    ticketTypes
  )
  const needsValue = !VALUELESS_OPERATORS.has(rule.op)
  const isDynamicAttributeField =
    isAttributeField(rule.field) ||
    isPersonAttributeField(rule.field) ||
    isCompanyAttributeField(rule.field)
  const unknownAttributeKey = isDynamicAttributeField && meta.unresolved
  const selectedAttribute = isAttributeField(rule.field)
    ? attributeItems.find((d) => attributeFieldForKey(d.key) === rule.field)
    : undefined
  const showAiHint = Boolean(selectedAttribute?.aiDetect)
  const operators =
    selectedAttribute?.conditionOnly && !meta.operators.includes(rule.op)
      ? [rule.op, ...meta.operators]
      : meta.operators

  const setField = (field: ConditionField) => {
    if (isAttributeField(field)) {
      const def = attributeFieldDefs.get(attributeKeyFromField(field))
      const op = resolveConditionField(intl, field, attributeFieldDefs).operators[0]!
      const value =
        def?.fieldType === 'select' && !def.conditionOnly
          ? (def.options?.[0]?.id ?? '')
          : def?.fieldType === 'checkbox'
            ? 'true'
            : ''
      onChange({ field, op, value })
      return
    }
    if (isPersonAttributeField(field) || isCompanyAttributeField(field)) {
      const key = isPersonAttributeField(field)
        ? personAttributeKeyFromField(field)
        : companyAttributeKeyFromField(field)
      const def = (
        isPersonAttributeField(field) ? personAttributeFieldDefs : companyAttributeFieldDefs
      ).get(key)
      const op = resolveConditionField(
        intl,
        field,
        undefined,
        undefined,
        personAttributeFieldDefs,
        companyAttributeFieldDefs
      ).operators[0]!
      const value = def?.type === 'boolean' ? 'true' : ''
      onChange({ field, op, value })
      return
    }
    // resolveConditionField (not the raw static meta) so conversation.team's
    // live-loaded options pick a real default instead of always landing on ''.
    const fieldMeta = resolveConditionField(
      intl,
      field,
      attributeFieldDefs,
      teams,
      undefined,
      undefined,
      ticketTypes
    )
    const op = OPERATORS_BY_KIND[fieldMeta.kind][0]!
    const value =
      fieldMeta.kind === 'choice'
        ? (fieldMeta.options?.[0]?.value ?? '')
        : fieldMeta.kind === 'boolean'
          ? 'true'
          : ''
    onChange({ field, op, value })
  }

  const setOp = (op: ConditionOperator) =>
    onChange({
      ...rule,
      op,
      value: isDateOperator(op)
        ? String(dateRuleDefault(op, isDateOperator(rule.op) ? dateDraftValue(rule.value) : null))
        : VALUELESS_OPERATORS.has(op)
          ? ''
          : rule.value,
    })

  const fieldSelector = (
    <Select
      defaultOpen={!!onDismiss}
      onOpenChange={(open) => {
        if (!open) onDismiss?.()
      }}
      value={blank ? null : rule.field}
      onValueChange={(f) => setField(f as ConditionField)}
    >
      <SelectTrigger
        aria-label={intl.formatMessage(M.chooseField)}
        size="sm"
        className="min-w-0 flex-1"
      >
        <SelectValue placeholder={intl.formatMessage(M.configure)} />
      </SelectTrigger>
      <SelectContent>
        {STATIC_CONDITION_FIELD_GROUPS.map(
          (g) =>
            g.fields.length > 0 && (
              <SelectGroup key={g.label}>
                <SelectLabel>
                  {intl.formatMessage(
                    CONDITION_FIELD_GROUP_MESSAGES[
                      g.label as keyof typeof CONDITION_FIELD_GROUP_MESSAGES
                    ]
                  )}
                </SelectLabel>
                {g.fields
                  .filter(
                    (f) =>
                      f !== 'ticket.new_value' ||
                      triggerType === 'ticket.updated' ||
                      rule.field === f
                  )
                  .map((f) => (
                    <SelectItem key={f} value={f}>
                      {intl.formatMessage(CONDITION_FIELD_MESSAGES[f])}
                    </SelectItem>
                  ))}
              </SelectGroup>
            )
        )}
        {attributeItems.length > 0 && (
          <SelectGroup>
            <SelectLabel>{intl.formatMessage(R.conversationAttribute)}</SelectLabel>
            {attributeItems.map((d) => (
              <SelectItem key={d.key} value={attributeFieldForKey(d.key)}>
                {d.label}
                {d.aiDetect ? <AiFieldBadge /> : null}
              </SelectItem>
            ))}
          </SelectGroup>
        )}
        {personAttributeItems.length > 0 && (
          <SelectGroup>
            <SelectLabel>{intl.formatMessage(R.userAttribute)}</SelectLabel>
            {personAttributeItems.map((d) => (
              <SelectItem key={d.key} value={personAttributeFieldForKey(d.key)}>
                {d.label}
              </SelectItem>
            ))}
          </SelectGroup>
        )}
        {companyAttributeItems.length > 0 && (
          <SelectGroup>
            <SelectLabel>{intl.formatMessage(R.companyAttribute)}</SelectLabel>
            {companyAttributeItems.map((d) => (
              <SelectItem key={d.key} value={companyAttributeFieldForKey(d.key)}>
                {d.label}
              </SelectItem>
            ))}
          </SelectGroup>
        )}
        {/* A stored graph can reference an attribute key with no live
                definition (archived, or authored before/after the current
                registry): inject a selectable item so the trigger still
                displays it, instead of rendering blank. */}
        {unknownAttributeKey && <SelectItem value={rule.field}>{meta.label}</SelectItem>}
      </SelectContent>
    </Select>
  )

  if (blank) return <div className="flex">{fieldSelector}</div>

  return (
    <div className="space-y-1.5 rounded-md border bg-muted/30 p-2">
      <div className="flex items-center gap-1.5">
        {fieldSelector}
        <button
          type="button"
          aria-label={intl.formatMessage(R.removeRule)}
          onClick={onRemove}
          className="rounded-md p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-destructive"
        >
          <XMarkIcon className="size-3.5" />
        </button>
      </div>
      {showAiHint && (
        <p className="text-[11px] text-muted-foreground">
          {intl.formatMessage({
            id: 'automation.condition.aiHint',
            defaultMessage:
              'Classified by Quackback AI when conversations settle. Requires Inbox AI.',
          })}
        </p>
      )}
      <div
        className={cn(
          'flex gap-1.5',
          isDateOperator(rule.op) && 'flex-wrap [&>div]:basis-48',
          rule.field === 'conversation.inbound_address' ? 'flex-col items-stretch' : 'items-center'
        )}
      >
        <Select value={rule.op} onValueChange={(op) => setOp(op as ConditionOperator)}>
          <SelectTrigger
            size="sm"
            aria-label={intl.formatMessage(M.fieldDetails)}
            className={cn(
              'min-w-0',
              rule.field === 'conversation.inbound_address'
                ? 'w-full'
                : needsValue
                  ? 'max-w-[46%] shrink-0'
                  : 'flex-1'
            )}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {operators.map((op) => (
              <SelectItem key={op} value={op}>
                {intl.formatMessage(OPERATOR_MESSAGES[op])}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {needsValue && (
          <RuleValueEditor
            rule={rule}
            attributeItems={attributeItems}
            personAttributeFieldDefs={personAttributeFieldDefs}
            companyAttributeFieldDefs={companyAttributeFieldDefs}
            teams={teams}
            ticketTypes={ticketTypes}
            onChange={onChange}
          />
        )}
      </div>
    </div>
  )
}

function RuleValueEditor({
  rule,
  attributeItems,
  personAttributeFieldDefs,
  companyAttributeFieldDefs,
  teams,
  ticketTypes,
  onChange,
}: {
  rule: ConditionRuleDraft
  attributeItems: ConditionAttribute[]
  personAttributeFieldDefs: ReadonlyMap<string, PersonCompanyAttributeFieldDef>
  companyAttributeFieldDefs: ReadonlyMap<string, PersonCompanyAttributeFieldDef>
  teams: ReadonlyMap<string, string>
  ticketTypes: ReadonlyMap<string, string>
  onChange: (rule: ConditionRuleDraft) => void
}) {
  const intl = useIntl()
  if (isAttributeField(rule.field)) {
    return (
      <AttributeRuleValueEditor rule={rule} attributeItems={attributeItems} onChange={onChange} />
    )
  }
  if (isPersonAttributeField(rule.field) || isCompanyAttributeField(rule.field)) {
    const defs = isPersonAttributeField(rule.field)
      ? personAttributeFieldDefs
      : companyAttributeFieldDefs
    return <PersonCompanyAttributeRuleValueEditor rule={rule} defs={defs} onChange={onChange} />
  }

  const meta = resolveConditionField(
    intl,
    rule.field,
    undefined,
    teams,
    undefined,
    undefined,
    ticketTypes
  )
  const set = (value: string) => onChange({ ...rule, value })

  if (rule.field === 'conversation.inbound_address')
    return <InboundAddressPicker value={rule.value} onChange={set} />
  if (meta.kind === 'choice') {
    return (
      <Select value={rule.value} onValueChange={set}>
        <SelectTrigger size="xs" className="min-w-0 flex-1">
          <SelectValue placeholder={intl.formatMessage(R.choose)} />
        </SelectTrigger>
        <SelectContent>
          {(meta.options ?? []).map((o) => (
            <SelectItem key={o.value} value={o.value}>
              {o.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    )
  }
  if (meta.kind === 'boolean') {
    return (
      <Select value={rule.value || 'true'} onValueChange={set}>
        <SelectTrigger size="xs" className="min-w-0 flex-1">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="true">{intl.formatMessage(R.yes)}</SelectItem>
          <SelectItem value="false">{intl.formatMessage(R.no)}</SelectItem>
        </SelectContent>
      </Select>
    )
  }
  return (
    <Input
      type={meta.kind === 'number' ? 'number' : 'text'}
      value={rule.value}
      onChange={(e) => set(e.target.value)}
      placeholder={meta.placeholder}
      className="h-6 min-w-0 flex-1 px-1.5 text-xs"
    />
  )
}

/** Encode/decode between the rule draft's string encoding (comma-joined for
 *  multi-value, 'true'/'false' for checkbox) and AttributeValueInput's typed
 *  JSON value — the same shapes ruleToLeaf/leafToRule use for the stored
 *  condition, so a value round-trips identically through either editor. */
function decodeAttributeRuleValue(
  fieldType: ConditionAttribute['fieldType'],
  raw: string
): unknown {
  if (fieldType === 'multi_select') {
    return raw
      ? raw
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
      : []
  }
  if (fieldType === 'checkbox') return raw === 'true'
  if (fieldType === 'number') return raw === '' ? null : Number(raw)
  return raw === '' ? null : raw
}

function encodeAttributeRuleValue(value: AttributeInputValue): string {
  if (value === null || value === undefined) return ''
  if (Array.isArray(value)) return value.join(', ')
  return String(value)
}

function AttributeRuleValueEditor({
  rule,
  attributeItems,
  onChange,
}: {
  rule: ConditionRuleDraft
  attributeItems: ConditionAttribute[]
  onChange: (rule: ConditionRuleDraft) => void
}) {
  const intl = useIntl()
  // Only ever rendered when RuleValueEditor has already confirmed this, but
  // guard again here so the narrowing (and attributeKeyFromField's type) is
  // sound without a cast.
  if (!isAttributeField(rule.field)) return null
  const key = attributeKeyFromField(rule.field)
  const def = attributeItems.find((d) => d.key === key)

  if (isDateOperator(rule.op)) {
    return (
      <DateRuleInput
        operator={rule.op}
        value={dateDraftValue(rule.value)}
        onChange={(value) => onChange({ ...rule, value: String(value) })}
      />
    )
  }

  // Preserve a raw value saved before the workspace had a dropdown.
  const unlisted =
    def?.conditionOnly &&
    rule.value !== '' &&
    !def.options?.some((option) => option.id === rule.value)
  if (!def || unlisted) {
    // No live definition (archived / unknown key): keep the raw text input so
    // the rule stays editable, same fallback action-editor uses for an
    // unknown set_attribute key.
    return (
      <Input
        value={rule.value}
        onChange={(e) => onChange({ ...rule, value: e.target.value })}
        placeholder={intl.formatMessage(R.value)}
        className="h-6 min-w-0 flex-1 px-1.5 text-xs"
      />
    )
  }

  return (
    <AttributeValueInput
      definition={def}
      value={decodeAttributeRuleValue(def.fieldType, rule.value)}
      onChange={(value) => onChange({ ...rule, value: encodeAttributeRuleValue(value) })}
      className="h-6 flex-1 text-xs"
    />
  )
}

/** person.attr / company.attr have no select/multi_select in their registry
 *  (UserAttributeType/CompanyAttributeType: string|number|boolean|date|
 *  currency), so AttributeValueInput is reused via a synthesized fieldType
 *  rather than the live definition's own — `options` is always undefined. */
const PERSON_COMPANY_TYPE_TO_FIELD_TYPE: Record<
  PersonCompanyAttributeType,
  ConditionAttribute['fieldType']
> = {
  string: 'text',
  number: 'number',
  boolean: 'checkbox',
  date: 'date',
  currency: 'number',
}

function decodePersonCompanyRuleValue(type: PersonCompanyAttributeType, raw: string): unknown {
  if (type === 'boolean') return raw === 'true'
  if (type === 'number' || type === 'currency') return raw === '' ? null : Number(raw)
  return raw === '' ? null : raw
}

function PersonCompanyAttributeRuleValueEditor({
  rule,
  defs,
  onChange,
}: {
  rule: ConditionRuleDraft
  defs: ReadonlyMap<string, PersonCompanyAttributeFieldDef>
  onChange: (rule: ConditionRuleDraft) => void
}) {
  const intl = useIntl()
  if (!(isPersonAttributeField(rule.field) || isCompanyAttributeField(rule.field))) return null
  const key = isPersonAttributeField(rule.field)
    ? personAttributeKeyFromField(rule.field)
    : companyAttributeKeyFromField(rule.field)
  const def = defs.get(key)

  if (!def) {
    // No live definition (archived / unknown key): keep the raw text input,
    // same fallback AttributeRuleValueEditor uses for an unknown
    // conversation.attr key.
    return (
      <Input
        value={rule.value}
        onChange={(e) => onChange({ ...rule, value: e.target.value })}
        placeholder={intl.formatMessage(R.value)}
        className="h-6 min-w-0 flex-1 px-1.5 text-xs"
      />
    )
  }

  return (
    <AttributeValueInput
      definition={{ fieldType: PERSON_COMPANY_TYPE_TO_FIELD_TYPE[def.type], options: null }}
      value={decodePersonCompanyRuleValue(def.type, rule.value)}
      onChange={(value) => onChange({ ...rule, value: encodeAttributeRuleValue(value) })}
      className="h-6 flex-1 text-xs"
    />
  )
}
