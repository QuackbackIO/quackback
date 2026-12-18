'use client'

import { useIntl, FormattedMessage } from 'react-intl'
import React, { useState, useEffect } from 'react'
import { PlusIcon, XMarkIcon } from '@heroicons/react/24/solid'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from '@/components/ui/dialog'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { cn } from '@/lib/shared/utils'
import { slugify } from '@/lib/shared/utils/slugify'
import { isValidSegmentSlug, SEGMENT_SLUG_MAX } from '@/lib/shared/schemas/segments'
import { errorText } from '@/lib/client/error-text'
import type { SegmentId } from '@quackback/ids'
import {
  BUILTIN_FIELDS,
  BUILTIN_FIELD_MAP,
  DEFAULT_OPERATORS,
  getFieldOperators,
} from '@/lib/shared/segment-builtin-fields'
import type { FieldOperator } from '@/lib/shared/segment-builtin-fields'
import { SearchableInput } from '@/components/ui/searchable-input'
import { fetchSegmentAttributeValuesFn } from '@/lib/server/functions/admin'
import { CUSTOM_ATTR_PREFIX, COMPANY_ATTR_PREFIX } from './segment-utils'
import { allowedValueLabel, fieldLabel, operatorLabel } from './segment-rule-words'

// Attributes with DB-backed value typeahead. Matches SEARCHABLE_ATTRIBUTES
// in segment-attribute-values.ts; kept duplicated here to avoid pulling
// a server-only module into the client bundle.
const SEARCHABLE_VALUE_ATTRIBUTES = new Set(['country', 'locale', 'name', 'email', 'signup_source'])

type RuleOperator = FieldOperator

export interface RuleCondition {
  attribute: string
  operator: RuleOperator
  value: string
  metadataKey?: string
}

export interface CustomAttrDef {
  id: string
  key: string
  label: string
  type: 'string' | 'number' | 'boolean' | 'date' | 'currency'
  currencyCode?: string | null
  description?: string | null
}

/** Operators for custom attributes and the metadata_key escape hatch */
const CUSTOM_ATTR_OPERATORS: Record<
  'string' | 'number' | 'boolean' | 'date' | 'currency',
  { value: RuleOperator; label: string }[]
> = {
  string: [...DEFAULT_OPERATORS.string] as { value: RuleOperator; label: string }[],
  number: [...DEFAULT_OPERATORS.number] as { value: RuleOperator; label: string }[],
  boolean: [...DEFAULT_OPERATORS.boolean] as { value: RuleOperator; label: string }[],
  date: [...DEFAULT_OPERATORS.date] as { value: RuleOperator; label: string }[],
  currency: [
    { value: 'gt', label: 'greater than' },
    { value: 'gte', label: 'at least' },
    { value: 'lt', label: 'less than' },
    { value: 'lte', label: 'at most' },
    { value: 'eq', label: 'equals' },
    { value: 'neq', label: 'not equals' },
    { value: 'is_set', label: 'is set' },
    { value: 'is_not_set', label: 'is not set' },
  ],
}

/** Operators for the metadata_key (Custom metadata key) escape hatch */
const METADATA_KEY_OPERATORS: { value: RuleOperator; label: string }[] = [
  { value: 'eq', label: 'equals' },
  { value: 'neq', label: 'not equals' },
  { value: 'contains', label: 'contains' },
  { value: 'is_set', label: 'is set' },
  { value: 'is_not_set', label: 'is not set' },
]

function getCustomAttrKey(attribute: string): string | null {
  return attribute.startsWith(CUSTOM_ATTR_PREFIX)
    ? attribute.slice(CUSTOM_ATTR_PREFIX.length)
    : null
}

function getCompanyAttrKey(attribute: string): string | null {
  return attribute.startsWith(COMPANY_ATTR_PREFIX)
    ? attribute.slice(COMPANY_ATTR_PREFIX.length)
    : null
}

/** Resolve operator list for any attribute string (built-in, custom, or metadata_key) */
function getOperatorsForAttribute(
  attribute: string,
  customAttributes?: CustomAttrDef[],
  companyAttributes?: CustomAttrDef[]
): { value: RuleOperator; label: string }[] {
  if (attribute === 'metadata_key') return METADATA_KEY_OPERATORS
  const companyKey = getCompanyAttrKey(attribute)
  if (companyKey !== null) {
    const def = companyAttributes?.find((a) => a.key === companyKey)
    return def ? CUSTOM_ATTR_OPERATORS[def.type] : CUSTOM_ATTR_OPERATORS.string
  }
  const customKey = getCustomAttrKey(attribute)
  if (customKey !== null) {
    const def = customAttributes?.find((a) => a.key === customKey)
    return def ? CUSTOM_ATTR_OPERATORS[def.type] : CUSTOM_ATTR_OPERATORS.string
  }
  const field = BUILTIN_FIELD_MAP.get(attribute)
  if (field) return [...getFieldOperators(field)] as { value: RuleOperator; label: string }[]
  // Unknown attribute from a saved rule: fall back to a minimal set so it
  // renders without crashing rather than offering operators that may not apply.
  return [
    { value: 'eq', label: 'equals' },
    { value: 'neq', label: 'not equals' },
    { value: 'is_set', label: 'is set' },
    { value: 'is_not_set', label: 'is not set' },
  ]
}

function RuleConditionRow({
  condition,
  onChange,
  onRemove,
  customAttributes,
  companyAttributes,
}: {
  condition: RuleCondition
  onChange: (updated: RuleCondition) => void
  onRemove: () => void
  customAttributes?: CustomAttrDef[]
  companyAttributes?: CustomAttrDef[]
}) {
  const intl = useIntl()
  const customAttrKey = getCustomAttrKey(condition.attribute)
  const companyAttrKey = getCompanyAttrKey(condition.attribute)
  const customAttrDef = customAttrKey
    ? (customAttributes?.find((a) => a.key === customAttrKey) ?? null)
    : companyAttrKey
      ? (companyAttributes?.find((a) => a.key === companyAttrKey) ?? null)
      : null
  const builtinField = BUILTIN_FIELD_MAP.get(condition.attribute)

  const operators = getOperatorsForAttribute(
    condition.attribute,
    customAttributes,
    companyAttributes
  )

  // Value input type classification
  const isNumericBuiltIn = builtinField?.type === 'number'
  const isCustomNumeric = customAttrDef?.type === 'number' || customAttrDef?.type === 'currency'
  const isCustomDate = customAttrDef?.type === 'date'
  const isNumeric = isNumericBuiltIn || isCustomNumeric || isCustomDate

  const isBooleanBuiltIn = builtinField?.type === 'boolean'
  const isCustomBoolean = customAttrDef?.type === 'boolean'
  const isBoolean = isBooleanBuiltIn || isCustomBoolean

  // Enum fields with a fixed set of allowed values (e.g. principal_type)
  const allowedValues = builtinField?.allowedValues
  // DB-backed value typeahead — skipped for substring operators (the
  // user is searching for a fragment, not picking an exact value) and
  // for the enum-style allowedValues path which uses a strict Select.
  const isSubstringOp =
    condition.operator === 'contains' ||
    condition.operator === 'starts_with' ||
    condition.operator === 'ends_with'
  const useSearchableInput =
    !isSubstringOp && !allowedValues && SEARCHABLE_VALUE_ATTRIBUTES.has(condition.attribute)

  const isPresenceOp = condition.operator === 'is_set' || condition.operator === 'is_not_set'

  const getFirstOperator = (attr: string): RuleOperator => {
    return (getOperatorsForAttribute(attr, customAttributes, companyAttributes)[0]?.value ??
      'eq') as RuleOperator
  }

  return (
    <div className="flex items-start gap-2">
      {/* Attribute */}
      <Select
        value={condition.attribute}
        onValueChange={(val) =>
          onChange({
            ...condition,
            attribute: val,
            operator: getFirstOperator(val),
            value: '',
            metadataKey: getCustomAttrKey(val) ?? getCompanyAttrKey(val) ?? undefined,
          })
        }
      >
        <SelectTrigger size="sm" className="w-[160px] shrink-0">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {(
            [
              {
                group: 'attribute',
                label: intl.formatMessage({
                  id: 'admin.people.segmentForm.builtInFields',
                  defaultMessage: 'Built-in fields',
                }),
              },
              {
                group: 'account',
                label: intl.formatMessage({
                  id: 'admin.people.segmentForm.account',
                  defaultMessage: 'Account',
                }),
              },
              {
                group: 'activity',
                label: intl.formatMessage({
                  id: 'admin.people.segmentForm.activity',
                  defaultMessage: 'Activity',
                }),
              },
              {
                group: 'company',
                label: intl.formatMessage({
                  id: 'admin.people.segmentForm.company',
                  defaultMessage: 'Company',
                }),
              },
            ] as const
          ).map(({ group, label }, i) => {
            const fields = BUILTIN_FIELDS.filter((f) => f.group === group)
            return (
              <React.Fragment key={group}>
                {i > 0 && <SelectSeparator />}
                <SelectGroup>
                  <SelectLabel className="px-2 py-1.5">{label}</SelectLabel>
                  {fields.map((field) => (
                    <SelectItem key={field.key} value={field.key}>
                      {fieldLabel(intl, field)}
                    </SelectItem>
                  ))}
                  {group === 'attribute' && (
                    <SelectItem value="metadata_key">
                      <FormattedMessage
                        id="admin.people.segmentForm.metadataKey"
                        defaultMessage="Custom metadata key"
                      />
                    </SelectItem>
                  )}
                </SelectGroup>
              </React.Fragment>
            )
          })}
          {customAttributes && customAttributes.length > 0 && (
            <>
              <SelectSeparator />
              <SelectGroup>
                <SelectLabel className="px-2 py-1.5">
                  <FormattedMessage
                    id="admin.people.segmentForm.customAttributes"
                    defaultMessage="Custom attributes"
                  />
                </SelectLabel>
                {customAttributes.map((attr) => (
                  <SelectItem
                    key={`${CUSTOM_ATTR_PREFIX}${attr.key}`}
                    value={`${CUSTOM_ATTR_PREFIX}${attr.key}`}
                  >
                    {attr.label}
                  </SelectItem>
                ))}
              </SelectGroup>
            </>
          )}
          {companyAttributes && companyAttributes.length > 0 && (
            <>
              <SelectSeparator />
              <SelectGroup>
                <SelectLabel className="px-2 py-1.5">
                  <FormattedMessage
                    id="admin.people.segmentForm.companyAttributes"
                    defaultMessage="Company attributes"
                  />
                </SelectLabel>
                {companyAttributes.map((attr) => (
                  <SelectItem
                    key={`${COMPANY_ATTR_PREFIX}${attr.key}`}
                    value={`${COMPANY_ATTR_PREFIX}${attr.key}`}
                  >
                    {attr.label}
                  </SelectItem>
                ))}
              </SelectGroup>
            </>
          )}
        </SelectContent>
      </Select>

      {/* Operator */}
      <Select
        value={condition.operator}
        onValueChange={(val) => onChange({ ...condition, operator: val as RuleOperator })}
      >
        <SelectTrigger size="sm" className="w-[130px] shrink-0">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {operators.map((opt) => (
            <SelectItem key={opt.value} value={opt.value}>
              {operatorLabel(intl, opt.label)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>

      {condition.attribute === 'metadata_key' && (
        <Input
          className="h-8 text-xs w-[100px] shrink-0"
          placeholder={intl.formatMessage({
            id: 'admin.people.segmentForm.keyPlaceholder',
            defaultMessage: 'key',
          })}
          value={condition.metadataKey ?? ''}
          onChange={(e) => onChange({ ...condition, metadataKey: e.target.value })}
        />
      )}

      {!isPresenceOp && allowedValues && allowedValues.length > 0 && (
        <Select
          value={condition.value || String(allowedValues[0])}
          onValueChange={(val) => onChange({ ...condition, value: val })}
        >
          <SelectTrigger size="sm" className="flex-1">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {allowedValues.map((v) => (
              <SelectItem key={v} value={v}>
                {allowedValueLabel(intl, v)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}
      {!isPresenceOp && !allowedValues && isBoolean && (
        <Select
          value={condition.value || 'true'}
          onValueChange={(val) => onChange({ ...condition, value: val })}
        >
          <SelectTrigger size="sm" className="flex-1">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="true">
              <FormattedMessage id="admin.people.segmentForm.true" defaultMessage="True" />
            </SelectItem>
            <SelectItem value="false">
              <FormattedMessage id="admin.people.segmentForm.false" defaultMessage="False" />
            </SelectItem>
          </SelectContent>
        </Select>
      )}
      {!isPresenceOp && !allowedValues && !isBoolean && useSearchableInput && (
        <SearchableInput
          className="flex-1"
          value={condition.value}
          onChange={(v) => onChange({ ...condition, value: v })}
          placeholder={intl.formatMessage({
            id: 'admin.people.segmentForm.typeToSearch',
            defaultMessage: 'Type to search',
          })}
          fetchOptions={async (query) => {
            const res = await fetchSegmentAttributeValuesFn({
              data: {
                attribute: condition.attribute as
                  'country' | 'locale' | 'name' | 'email' | 'signup_source',
                query,
                limit: 20,
              },
            })
            return res.values.map((v) => ({
              value: v.value,
              meta: intl.formatMessage(
                {
                  id: 'admin.people.segmentForm.peopleCount',
                  defaultMessage: '{count, plural, one {# person} other {# people}}',
                },
                { count: v.count }
              ),
            }))
          }}
        />
      )}
      {!isPresenceOp && !allowedValues && !isBoolean && !useSearchableInput && (
        <Input
          className="h-8 text-xs flex-1"
          type={isNumeric ? 'number' : 'text'}
          placeholder={
            isNumeric
              ? '0'
              : intl.formatMessage({
                  id: 'admin.people.segmentForm.valuePlaceholder',
                  defaultMessage: 'value',
                })
          }
          value={condition.value}
          onChange={(e) => onChange({ ...condition, value: e.target.value })}
        />
      )}
      {isPresenceOp && <div className="flex-1" />}

      {/* Remove */}
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="h-8 w-8 p-0 shrink-0 text-muted-foreground hover:text-destructive"
        onClick={onRemove}
        aria-label={intl.formatMessage({
          id: 'admin.people.segmentForm.removeCondition',
          defaultMessage: 'Remove condition',
        })}
      >
        <XMarkIcon className="h-3.5 w-3.5" />
      </Button>
    </div>
  )
}

function RuleBuilder({
  match,
  conditions,
  onMatchChange,
  onConditionsChange,
  customAttributes,
  companyAttributes,
}: {
  match: 'all' | 'any'
  conditions: RuleCondition[]
  onMatchChange: (v: 'all' | 'any') => void
  onConditionsChange: (v: RuleCondition[]) => void
  customAttributes?: CustomAttrDef[]
  companyAttributes?: CustomAttrDef[]
}) {
  const handleAdd = () => {
    const firstField = BUILTIN_FIELDS[0]
    const firstOp = (getFieldOperators(firstField)[0]?.value ?? 'eq') as RuleOperator
    onConditionsChange([...conditions, { attribute: firstField.key, operator: firstOp, value: '' }])
  }

  const handleChange = (idx: number, updated: RuleCondition) => {
    const next = [...conditions]
    next[idx] = updated
    onConditionsChange(next)
  }

  const handleRemove = (idx: number) => {
    onConditionsChange(conditions.filter((_, i) => i !== idx))
  }

  return (
    <div className="space-y-3">
      {/* Match type */}
      <div className="flex items-center gap-2 text-xs text-muted-foreground">
        <span>
          <FormattedMessage
            id="admin.people.segmentForm.mustMatch"
            defaultMessage="Users must match"
          />
        </span>
        <Select value={match} onValueChange={(v) => onMatchChange(v as 'all' | 'any')}>
          <SelectTrigger size="sm" className="w-20">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">
              <FormattedMessage id="admin.people.segmentForm.matchAll" defaultMessage="ALL" />
            </SelectItem>
            <SelectItem value="any">
              <FormattedMessage id="admin.people.segmentForm.matchAny" defaultMessage="ANY" />
            </SelectItem>
          </SelectContent>
        </Select>
        <span>
          <FormattedMessage
            id="admin.people.segmentForm.ofTheseConditions"
            defaultMessage="of these conditions:"
          />
        </span>
      </div>

      {/* Conditions */}
      <div className="space-y-2">
        {conditions.map((cond, idx) => (
          <RuleConditionRow
            key={idx}
            condition={cond}
            onChange={(updated) => handleChange(idx, updated)}
            onRemove={() => handleRemove(idx)}
            customAttributes={customAttributes}
            companyAttributes={companyAttributes}
          />
        ))}
      </div>

      <Button type="button" variant="outline" size="sm" className="h-7 text-xs" onClick={handleAdd}>
        <PlusIcon className="h-3.5 w-3.5 me-1" />
        <FormattedMessage
          id="admin.people.segmentForm.addCondition"
          defaultMessage="Add condition"
        />
      </Button>
    </div>
  )
}

export interface SegmentFormValues {
  name: string
  /**
   * In `initialValues`, the stored slug. On submit, the slug to set. Create
   * sends the slug the field shows (absent only when the name has no slug
   * form, so the server derives one). Update sends it only when the person
   * changed it, and otherwise keeps the stored one.
   */
  slug?: string
  description: string
  type: 'manual' | 'dynamic'
  rules: {
    match: 'all' | 'any'
    conditions: RuleCondition[]
  }
}

interface SegmentFormDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  initialValues?: Partial<SegmentFormValues> & { id?: SegmentId }
  onSubmit: (values: SegmentFormValues) => Promise<void>
  isPending?: boolean
  customAttributes?: CustomAttrDef[]
  companyAttributes?: CustomAttrDef[]
}

export function SegmentFormDialog({
  open,
  onOpenChange,
  initialValues,
  onSubmit,
  isPending,
  customAttributes,
  companyAttributes,
}: SegmentFormDialogProps) {
  const intl = useIntl()
  const isEditing = !!initialValues?.id

  const savedSlug = initialValues?.slug ?? null
  const [name, setName] = useState(initialValues?.name ?? '')
  // null while the slug follows the name (a new segment the person has not
  // given a slug).
  const [slug, setSlug] = useState<string | null>(savedSlug)
  const [description, setDescription] = useState(initialValues?.description ?? '')
  const [type, setType] = useState<'manual' | 'dynamic'>(initialValues?.type ?? 'manual')
  const [ruleMatch, setRuleMatch] = useState<'all' | 'any'>(initialValues?.rules?.match ?? 'all')
  const [conditions, setConditions] = useState<RuleCondition[]>(
    (initialValues?.rules?.conditions as RuleCondition[]) ?? []
  )
  const [submitError, setSubmitError] = useState<string | null>(null)

  // Reset when dialog opens with new initial values
  useEffect(() => {
    if (open) {
      setName(initialValues?.name ?? '')
      setSlug(savedSlug)
      setDescription(initialValues?.description ?? '')
      setType(initialValues?.type ?? 'manual')
      setRuleMatch(initialValues?.rules?.match ?? 'all')
      setConditions((initialValues?.rules?.conditions as RuleCondition[]) ?? [])
      setSubmitError(null)
    }
  }, [open])

  const slugChanged = slug !== null && slug !== savedSlug
  const slugInvalid = slugChanged && !isValidSegmentSlug(slug)
  // The slug the field shows. On create it is also the slug sent, so a taken
  // one is refused under the form rather than stored with a suffix.
  const shownSlug = slug ?? slugify(name, { maxLength: SEGMENT_SLUG_MAX })

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setSubmitError(null)
    try {
      await onSubmit({
        name: name.trim(),
        slug: isEditing ? (slugChanged ? slug : undefined) : shownSlug || undefined,
        description: description.trim(),
        type,
        rules: {
          match: ruleMatch,
          conditions,
        },
      })
    } catch (error) {
      setSubmitError(
        errorText(
          error,
          intl.formatMessage({
            id: 'admin.people.segmentForm.saveFailed',
            defaultMessage: "Couldn't save the segment",
          })
        )
      )
    }
  }

  const canSubmit =
    name.trim().length > 0 && !slugInvalid && (type === 'manual' || conditions.length > 0)

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>
            {isEditing
              ? intl.formatMessage({
                  id: 'admin.people.segmentForm.editTitle',
                  defaultMessage: 'Edit segment',
                })
              : intl.formatMessage({
                  id: 'admin.people.segmentForm.createTitle',
                  defaultMessage: 'Create segment',
                })}
          </DialogTitle>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="space-y-5">
          {/* Type selector - only when creating */}
          {!isEditing && (
            <div className="flex gap-3">
              {(['manual', 'dynamic'] as const).map((t) => (
                <button
                  key={t}
                  type="button"
                  onClick={() => setType(t)}
                  className={cn(
                    'flex-1 px-4 py-3 rounded-lg border-2 text-start transition-colors',
                    type === t
                      ? 'border-primary bg-primary/5'
                      : 'border-border hover:border-border/80'
                  )}
                >
                  <div className="font-medium text-sm">
                    {t === 'manual'
                      ? intl.formatMessage({
                          id: 'admin.people.segmentForm.manual',
                          defaultMessage: 'Manual',
                        })
                      : intl.formatMessage({
                          id: 'admin.people.segmentForm.dynamic',
                          defaultMessage: 'Dynamic',
                        })}
                  </div>
                  <div className="text-xs text-muted-foreground mt-0.5">
                    {t === 'manual'
                      ? intl.formatMessage({
                          id: 'admin.people.segmentForm.manualHint',
                          defaultMessage: 'Manually assign users to this segment',
                        })
                      : intl.formatMessage({
                          id: 'admin.people.segmentForm.dynamicHint',
                          defaultMessage: 'Auto-populate based on rules',
                        })}
                  </div>
                </button>
              ))}
            </div>
          )}

          {/* Name */}
          <div className="space-y-1.5">
            <Label htmlFor="seg-name">
              <FormattedMessage id="admin.people.segmentForm.name" defaultMessage="Name" />
            </Label>
            <Input
              id="seg-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={intl.formatMessage({
                id: 'admin.people.segmentForm.namePlaceholder',
                defaultMessage: 'Enterprise customers',
              })}
              required
            />
          </div>

          {/* Slug */}
          <div className="space-y-1.5">
            <Label htmlFor="seg-slug">
              <FormattedMessage id="admin.people.segmentForm.slug" defaultMessage="Slug" />
            </Label>
            <Input
              id="seg-slug"
              dir="ltr"
              className="typed-field"
              value={shownSlug}
              maxLength={SEGMENT_SLUG_MAX}
              aria-invalid={slugInvalid || undefined}
              // Clearing a new segment's slug hands it back to the name.
              onChange={(e) => setSlug(e.target.value === '' && !isEditing ? null : e.target.value)}
            />
            <p
              className={cn('text-xs', slugInvalid ? 'text-destructive' : 'text-muted-foreground')}
            >
              {slugInvalid ? (
                <FormattedMessage
                  id="admin.people.segmentForm.slugInvalid"
                  defaultMessage="Use only lowercase letters, digits and hyphens."
                />
              ) : isEditing && slugChanged ? (
                <FormattedMessage
                  id="admin.people.segmentForm.slugChangeWarning"
                  defaultMessage="Widget sign-ins that still send the old slug will stop matching this segment."
                />
              ) : (
                <FormattedMessage
                  id="admin.people.segmentForm.slugHint"
                  defaultMessage="Widget sign-ins and the API use the slug to find this segment."
                />
              )}
            </p>
          </div>

          {/* Description */}
          <div className="space-y-1.5">
            <Label htmlFor="seg-desc">
              <FormattedMessage
                id="admin.people.segmentForm.description"
                defaultMessage="Description <muted>(optional)</muted>"
                values={{
                  muted: (chunks) => (
                    <span className="text-muted-foreground font-normal">{chunks}</span>
                  ),
                }}
              />
            </Label>
            <Input
              id="seg-desc"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder={intl.formatMessage({
                id: 'admin.people.segmentForm.descriptionPlaceholder',
                defaultMessage: 'High-activity users with 10+ posts',
              })}
            />
          </div>

          {/* Rules (dynamic only) */}
          {type === 'dynamic' && (
            <div className="space-y-2 border border-border/50 rounded-lg p-4 bg-muted/20">
              <Label className="text-sm font-medium">
                <FormattedMessage id="admin.people.segmentForm.rules" defaultMessage="Rules" />
              </Label>
              <p className="text-xs text-muted-foreground">
                <FormattedMessage
                  id="admin.people.segmentForm.rulesHint"
                  defaultMessage="Define conditions to automatically match users. Membership is refreshed when you trigger evaluation."
                />
              </p>
              <p className="text-xs text-muted-foreground">
                <FormattedMessage
                  id="admin.people.segmentForm.audienceHint"
                  defaultMessage="Heads up: segments only include users in your audience. Your team and admins won't show up here, even if they match the rules."
                />
              </p>
              <RuleBuilder
                match={ruleMatch}
                conditions={conditions}
                onMatchChange={setRuleMatch}
                onConditionsChange={setConditions}
                customAttributes={customAttributes}
                companyAttributes={companyAttributes}
              />
            </div>
          )}

          {submitError && (
            <p role="alert" className="text-sm text-destructive">
              {submitError}
            </p>
          )}

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
              disabled={isPending}
            >
              <FormattedMessage id="admin.people.segmentForm.cancel" defaultMessage="Cancel" />
            </Button>
            <Button type="submit" disabled={!canSubmit || isPending}>
              {isPending
                ? intl.formatMessage({
                    id: 'admin.people.segmentForm.saving',
                    defaultMessage: 'Saving…',
                  })
                : isEditing
                  ? intl.formatMessage({
                      id: 'admin.people.segmentForm.saveChanges',
                      defaultMessage: 'Save changes',
                    })
                  : intl.formatMessage({
                      id: 'admin.people.segmentForm.createTitle',
                      defaultMessage: 'Create segment',
                    })}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
