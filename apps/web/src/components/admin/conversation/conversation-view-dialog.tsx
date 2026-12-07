import { type MessageDescriptor } from 'react-intl'
import { useOptionalIntl } from '@/components/ui/use-optional-intl'
import { memo, useEffect, useState } from 'react'
import type { IntlShape } from 'react-intl'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { PlusIcon, TrashIcon } from '@heroicons/react/24/solid'
import type { ConversationViewId } from '@quackback/ids'
import {
  createConversationViewFn,
  updateConversationViewFn,
} from '@/lib/server/functions/conversation-views'
import { conversationKeys } from '@/lib/client/queries/conversation-keys'
import {
  TERMLESS_CONVERSATION_SORTS,
  CONVERSATION_VIEW_RULE_FIELDS,
  TICKET_VIEW_RULE_FIELDS,
  VALUELESS_ATTRIBUTE_OPERATORS,
  MAX_VIEW_RULES,
  conversationViewFiltersSchema,
  type TermlessConversationSort,
  type ConversationViewDTO,
  type ConversationViewRule,
  type ConversationViewRuleField,
  type ConversationAttributeOperator,
} from '@/lib/shared/conversation/views'
import { TICKET_TYPES, TICKET_STATUS_CATEGORIES, TICKET_STAGES } from '@/lib/shared/db-types'
import { TICKET_DUE_FILTERS, type TicketDueFilter } from '@/lib/shared/ticket-due'
import { ticketTypeLabel } from '@/components/admin/inbox/ticket-chips'
import {
  useConversationTagsWithCounts,
  useInboxTeams,
  useSupportTicketsEnabled,
} from '@/components/admin/conversation/inbox-nav-sidebar'
import { conversationAttributeQueries } from '@/lib/client/queries/conversation-attributes'
import type { ConversationAttributeItem } from '@/lib/client/queries/conversation-attributes'
import {
  AttributeValueInput,
  type AttributeInputValue,
} from '@/components/admin/conversation/attribute-value-input'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { cn } from '@/lib/shared/utils'
import { toastError } from '@/lib/client/error-notice'
import {
  PRIORITY_LABELS,
  SORT_LABELS,
  STATUS_LABELS,
  TICKET_CATEGORY_LABELS,
  TICKET_STAGE_LABELS,
  formatLabel,
} from './inbox-labels'

// A rule while being edited: value may be blank until the teammate picks one.
// The fixed-field shape carries a plain string value (as before); an attribute
// rule (§C2.7) carries its own key/operator alongside a typed
// AttributeInputValue — AttributeValueInput already emits that shape, so no
// string encode/decode round-trip is needed the way the workflow condition
// editor's shared ConditionRuleDraft requires.
type FixedDraftRule = { field: ConversationViewRuleField; value: string }
type AttributeDraftRule = {
  field: 'attribute'
  key: string
  operator: ConversationAttributeOperator
  value: AttributeInputValue
}
type DraftRule = FixedDraftRule | AttributeDraftRule

/** The Select's synthetic value for an attribute row — decoded back into
 *  `{ field: 'attribute', key }` by `setRuleField`. */
const ATTR_FIELD_PREFIX = 'attr:'
const attrFieldValue = (key: string) => `${ATTR_FIELD_PREFIX}${key}`
const isAttrFieldValue = (v: string) => v.startsWith(ATTR_FIELD_PREFIX)
const attrKeyFromFieldValue = (v: string) => v.slice(ATTR_FIELD_PREFIX.length)

/** Operators offered per attribute field type — mirrors
 *  ATTRIBUTE_OPERATORS_BY_TYPE in components/admin/automation/workflow-graph.ts
 *  (re-declared, not imported: that module is workflow-builder-specific and
 *  pulls in workflow-schema types this dialog has no business depending on). */
const ATTRIBUTE_OPERATORS_BY_TYPE: Record<
  ConversationAttributeItem['fieldType'],
  readonly ConversationAttributeOperator[]
> = {
  text: ['contains', 'not_contains', 'eq', 'neq', 'is_set', 'is_empty'],
  number: ['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'is_set', 'is_empty'],
  select: ['eq', 'neq', 'is_set', 'is_empty'],
  multi_select: ['includes_any', 'excludes_all', 'is_set', 'is_empty'],
  checkbox: ['eq'],
  date: ['is_set', 'is_empty'],
}

const ATTRIBUTE_OPERATOR_LABELS: Record<ConversationAttributeOperator, string> = {
  eq: 'is',
  neq: 'is not',
  contains: 'contains',
  not_contains: "doesn't contain",
  gt: 'is more than',
  gte: 'is at least',
  lt: 'is less than',
  lte: 'is at most',
  includes_any: 'includes any of',
  excludes_all: 'includes none of',
  is_set: 'is set',
  is_empty: 'is empty',
}

/** The default draft for a freshly-picked attribute — first operator for its
 *  type, a sensible starting value (or null for valueless-first types). */
function defaultAttributeRule(key: string, def?: ConversationAttributeItem): AttributeDraftRule {
  const operators = def ? ATTRIBUTE_OPERATORS_BY_TYPE[def.fieldType] : (['is_set'] as const)
  const operator = operators[0]!
  const value: AttributeInputValue =
    !def || VALUELESS_ATTRIBUTE_OPERATORS.has(operator)
      ? null
      : def.fieldType === 'select'
        ? (def.options?.[0]?.id ?? null)
        : def.fieldType === 'checkbox'
          ? false
          : null
  return { field: 'attribute', key, operator, value }
}

const FIELD_LABELS: Record<ConversationViewRuleField, MessageDescriptor> = {
  status: { id: 'admin.inbox.conversationViewDialog.field.status', defaultMessage: 'Status' },
  priority: { id: 'admin.inbox.conversationViewDialog.field.priority', defaultMessage: 'Priority' },
  assignee: { id: 'admin.inbox.conversationViewDialog.field.assignee', defaultMessage: 'Assignee' },
  team: { id: 'admin.inbox.conversationViewDialog.field.team', defaultMessage: 'Team' },
  tag: { id: 'admin.inbox.conversationViewDialog.field.tag', defaultMessage: 'Tag' },
  source: { id: 'admin.inbox.conversationViewDialog.field.source', defaultMessage: 'Channel' },
  waiting: { id: 'admin.inbox.conversationViewDialog.field.waiting', defaultMessage: 'Waiting' },
  kind: { id: 'admin.inbox.conversationViewDialog.field.kind', defaultMessage: 'Item kind' },
  ticket_type: {
    id: 'admin.inbox.conversationViewDialog.field.ticketType',
    defaultMessage: 'Ticket type',
  },
  ticket_status_category: {
    id: 'admin.inbox.conversationViewDialog.field.ticketStatusCategory',
    defaultMessage: 'Ticket status',
  },
  ticket_stage: {
    id: 'admin.inbox.conversationViewDialog.field.ticketStage',
    defaultMessage: 'Ticket stage',
  },
  ticket_due: { id: 'admin.inbox.views.field.ticketDue', defaultMessage: 'Ticket due date' },
}

const STATUS_OPTIONS = ['open', 'snoozed', 'closed']
const PRIORITY_OPTIONS = ['none', 'low', 'medium', 'high', 'urgent']
const ASSIGNEE_OPTIONS: Array<{ value: string; label: MessageDescriptor }> = [
  { value: 'me', label: { id: 'admin.inbox.conversationViewDialog.me', defaultMessage: 'Me' } },
  {
    value: 'unassigned',
    label: { id: 'admin.inbox.conversationViewDialog.unassigned', defaultMessage: 'Unassigned' },
  },
]
const SOURCE_OPTIONS = ['widget', 'email']
const KIND_OPTIONS: Array<{ value: string; label: MessageDescriptor }> = [
  {
    value: 'conversation',
    label: {
      id: 'admin.inbox.conversationViewDialog.conversation',
      defaultMessage: 'Conversation',
    },
  },
  {
    value: 'ticket',
    label: { id: 'admin.inbox.conversationViewDialog.ticket', defaultMessage: 'Ticket' },
  },
]
// The due-date rule's options reuse the inbox Due date filter's wording.
const TICKET_DUE_LABELS: Record<TicketDueFilter, MessageDescriptor> = {
  overdue: { id: 'admin.inbox.filter.due.overdue', defaultMessage: 'Overdue' },
  due_soon: { id: 'admin.inbox.filter.due.dueSoon', defaultMessage: 'Due in the next 24 hours' },
  none: { id: 'admin.inbox.filter.due.none', defaultMessage: 'No due date' },
}
function ticketDueOptions(intl: IntlShape): Array<{ value: string; label: string }> {
  return TICKET_DUE_FILTERS.map((d) => ({
    value: d,
    label: intl.formatMessage(TICKET_DUE_LABELS[d]),
  }))
}

/** The default value for a freshly-picked field (so a new row is valid at once). */
function defaultValueFor(field: ConversationViewRuleField): string {
  switch (field) {
    case 'status':
      return 'open'
    case 'priority':
      return 'high'
    case 'assignee':
      return 'me'
    case 'source':
      return 'widget'
    case 'waiting':
      return 'true'
    case 'kind':
      return 'ticket'
    case 'ticket_type':
      return 'customer'
    case 'ticket_status_category':
      return 'open'
    case 'ticket_stage':
      return TICKET_STAGES[0]
    case 'ticket_due':
      return 'overdue'
    // team + tag depend on the loaded lists; the picker fills them in.
    default:
      return ''
  }
}

/** Seed a draft row from a saved rule (edit-open). */
function ruleToDraft(r: ConversationViewRule): DraftRule {
  if (r.field === 'attribute') {
    return {
      field: 'attribute',
      key: r.key,
      operator: r.operator,
      value: (r.value ?? null) as AttributeInputValue,
    }
  }
  return { field: r.field, value: String(r.value) }
}

/** Convert one draft row into the schema's rule shape, or null to drop it
 *  (an empty fixed-field value, an empty attribute key, or a value-required
 *  attribute operator with no value yet — same "not ready to save" semantics
 *  the pre-existing `r.value !== ''` filter used for fixed fields). */
function draftToRule(r: DraftRule): ConversationViewRule | null {
  if (r.field === 'attribute') {
    if (!r.key) return null
    const needsValue = !VALUELESS_ATTRIBUTE_OPERATORS.has(r.operator)
    if (needsValue && (r.value === null || r.value === undefined || r.value === '')) return null
    return {
      field: 'attribute',
      key: r.key,
      operator: r.operator,
      value: needsValue ? (r.value as Exclude<AttributeInputValue, null>) : undefined,
    } as ConversationViewRule
  }
  if (r.value === '') return null
  return (r.field === 'waiting' ? { field: 'waiting', value: true } : r) as ConversationViewRule
}

interface Props {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** The view being edited, or null/undefined to create a new one. */
  editing?: ConversationViewDTO | null
  /** Called after a successful create/update with the view id (route selects it). */
  onSaved?: (viewId: ConversationViewId) => void
}

/**
 * Create / edit a custom saved inbox view (support platform §4.6): a name, a
 * rule-row builder (cap 15 rules), a sort, and a shared toggle. Running the view
 * (rules → list filter) happens in the route; this dialog only defines it.
 */
export const ConversationViewDialog = memo(function ConversationViewDialog({
  open,
  onOpenChange,
  editing,
  onSaved,
}: Props) {
  const intl = useOptionalIntl()
  const queryClient = useQueryClient()
  const { data: tags } = useConversationTagsWithCounts()
  const { data: teams } = useInboxTeams()
  const supportTickets = useSupportTicketsEnabled()
  // Live (non-archived) attribute definitions back the "Conversation
  // attribute" field group — same live-definitions provider pattern the
  // workflow condition editor uses (WorkflowEntitiesProvider), read directly
  // here since this dialog doesn't otherwise need the workflow entities context.
  const { data: attributeDefs } = useQuery(conversationAttributeQueries.live())
  const attributes = attributeDefs ?? []
  // Ticket-only rule fields (§2.8) are hidden from the picker when the
  // workspace hasn't turned tickets on — an existing view already carrying
  // one still runs (the schema/translation don't gate on the flag), it just
  // can't be re-picked from a fresh row.
  const visibleFields = CONVERSATION_VIEW_RULE_FIELDS.filter(
    (f) => supportTickets || !(TICKET_VIEW_RULE_FIELDS as readonly string[]).includes(f)
  )

  const [name, setName] = useState('')
  const [rules, setRules] = useState<DraftRule[]>([])
  const [sort, setSort] = useState<TermlessConversationSort | ''>('')
  const [isShared, setIsShared] = useState(true)

  // Seed from the edited view on open (or reset for a create).
  useEffect(() => {
    if (!open) return
    if (editing) {
      setName(editing.name)
      setRules(editing.filters.rules.map(ruleToDraft))
      setSort(editing.sort ?? '')
      setIsShared(editing.isShared)
    } else {
      setName('')
      setRules([{ field: 'status', value: 'open' }])
      setSort('')
      setIsShared(true)
    }
  }, [open, editing])

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: conversationKeys.agentViews() })
    void queryClient.invalidateQueries({ queryKey: conversationKeys.agentConversations() })
  }

  const save = useMutation({
    mutationFn: async () => {
      // Build + validate the rule set (drops rows with no value, e.g. an empty
      // tag/team picker or an attribute rule with no value yet); the zod
      // schema is the same one the server enforces.
      const parsed = conversationViewFiltersSchema.safeParse({
        rules: rules.map(draftToRule).filter((r): r is ConversationViewRule => r !== null),
      })
      if (!parsed.success) throw new Error('This view has an invalid rule')
      const filters = parsed.data
      const sortValue = sort === '' ? null : sort
      if (editing) {
        await updateConversationViewFn({
          data: { id: editing.id, name: name.trim(), filters, sort: sortValue, isShared },
        })
        return editing.id
      }
      const res = await createConversationViewFn({
        data: { name: name.trim(), filters, sort: sortValue, isShared },
      })
      return res.id
    },
    onSuccess: (viewId) => {
      invalidate()
      toast.success(
        intl.formatMessage(
          editing
            ? {
                id: 'admin.inbox.conversationViewDialog.viewUpdated',
                defaultMessage: 'View updated',
              }
            : {
                id: 'admin.inbox.conversationViewDialog.viewCreated',
                defaultMessage: 'View created',
              }
        )
      )
      onOpenChange(false)
      onSaved?.(viewId)
    },
    onError: (error) => {
      toastError(
        error,
        intl.formatMessage({
          id: 'admin.inbox.conversationViewDialog.saveFailed',
          defaultMessage: 'Failed to save view',
        })
      )
    },
  })

  const canSave = name.trim().length > 0 && !save.isPending

  const setRuleField = (i: number, raw: string) =>
    setRules((rs) =>
      rs.map((r, j) => {
        if (j !== i) return r
        if (isAttrFieldValue(raw)) {
          const key = attrKeyFromFieldValue(raw)
          return defaultAttributeRule(
            key,
            attributes.find((d) => d.key === key)
          )
        }
        const field = raw as ConversationViewRuleField
        return { field, value: defaultValueFor(field) }
      })
    )
  const setRuleValue = (i: number, value: string) =>
    setRules((rs) => rs.map((r, j) => (j === i && r.field !== 'attribute' ? { ...r, value } : r)))
  const setAttributeRule = (i: number, rule: AttributeDraftRule) =>
    setRules((rs) => rs.map((r, j) => (j === i ? rule : r)))
  const removeRule = (i: number) => setRules((rs) => rs.filter((_, j) => j !== i))
  const addRule = () =>
    setRules((rs) =>
      rs.length >= MAX_VIEW_RULES ? rs : [...rs, { field: 'status', value: 'open' }]
    )

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>
            {intl.formatMessage(
              editing
                ? { id: 'admin.inbox.conversationViewDialog.editView', defaultMessage: 'Edit view' }
                : { id: 'admin.inbox.conversationViewDialog.newView', defaultMessage: 'New view' }
            )}
          </DialogTitle>
          <DialogDescription>
            {intl.formatMessage({
              id: 'admin.inbox.conversationViewDialog.aSavedSetOf',
              defaultMessage:
                'A saved set of filters over the inbox. Shared views are visible to the whole team.',
            })}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="view-name">
              {intl.formatMessage({
                id: 'admin.inbox.conversationViewDialog.name',
                defaultMessage: 'Name',
              })}
            </Label>
            <Input
              id="view-name"
              autoFocus
              value={name}
              maxLength={80}
              onChange={(e) => setName(e.target.value)}
              placeholder={intl.formatMessage({
                id: 'admin.inbox.conversationViewDialog.eGUrgentUnassigned',
                defaultMessage: 'e.g. Urgent & unassigned',
              })}
            />
          </div>

          <div className="space-y-1.5">
            <Label>
              {intl.formatMessage({
                id: 'admin.inbox.conversationViewDialog.rules',
                defaultMessage: 'Rules',
              })}
            </Label>
            <div className="space-y-2">
              {rules.map((rule, i) => (
                <div key={i} className="flex items-center gap-2">
                  <Select
                    value={rule.field === 'attribute' ? attrFieldValue(rule.key) : rule.field}
                    onValueChange={(v) => setRuleField(i, v)}
                  >
                    <SelectTrigger className="w-32 shrink-0">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectGroup>
                        {visibleFields.map((f) => (
                          <SelectItem key={f} value={f}>
                            {intl.formatMessage(FIELD_LABELS[f])}
                          </SelectItem>
                        ))}
                      </SelectGroup>
                      {attributes.length > 0 && (
                        <SelectGroup>
                          <SelectLabel>
                            {intl.formatMessage({
                              id: 'admin.inbox.conversationViewDialog.conversationAttribute',
                              defaultMessage: 'Conversation attribute',
                            })}
                          </SelectLabel>
                          {attributes.map((d) => (
                            <SelectItem key={d.key} value={attrFieldValue(d.key)}>
                              {d.label}
                            </SelectItem>
                          ))}
                        </SelectGroup>
                      )}
                      {/* A saved rule can reference an attribute key with no
                          live definition (archived, or authored before/after
                          this workspace's current registry) — inject a
                          selectable item so the trigger still displays it. */}
                      {rule.field === 'attribute' &&
                        !attributes.some((d) => d.key === rule.key) && (
                          <SelectItem value={attrFieldValue(rule.key)}>{rule.key}</SelectItem>
                        )}
                    </SelectContent>
                  </Select>
                  {rule.field === 'attribute' ? (
                    <AttributeRuleControls
                      rule={rule}
                      attributes={attributes}
                      onChange={(next) => setAttributeRule(i, next)}
                    />
                  ) : (
                    <RuleValue
                      rule={rule}
                      tags={(tags ?? []).map((t) => ({ id: t.id, name: t.name }))}
                      teams={(teams ?? []).map((t) => ({ id: t.id, name: t.name }))}
                      onChange={(v) => setRuleValue(i, v)}
                    />
                  )}
                  <button
                    type="button"
                    onClick={() => removeRule(i)}
                    aria-label={intl.formatMessage({
                      id: 'admin.inbox.conversationViewDialog.removeRule',
                      defaultMessage: 'Remove rule',
                    })}
                    className="flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-destructive"
                  >
                    <TrashIcon className="size-4" />
                  </button>
                </div>
              ))}
            </div>
            {rules.length < MAX_VIEW_RULES && (
              <button
                type="button"
                onClick={addRule}
                className="mt-1 inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline"
              >
                <PlusIcon className="size-3.5" />{' '}
                {intl.formatMessage({
                  id: 'admin.inbox.conversationViewDialog.addRule',
                  defaultMessage: 'Add rule',
                })}
              </button>
            )}
          </div>

          <div className="flex items-center gap-3">
            <Label htmlFor="view-sort" className="shrink-0">
              {intl.formatMessage({
                id: 'admin.inbox.conversationViewDialog.sort',
                defaultMessage: 'Sort',
              })}
            </Label>
            <Select
              value={sort || 'recent'}
              onValueChange={(v) => setSort(v as TermlessConversationSort)}
            >
              <SelectTrigger id="view-sort" className="w-48">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {/* Due date orders by a ticket's due date, so like the
                    ticket rule fields it is hidden when tickets are off
                    (unless this view already uses it). */}
                {TERMLESS_CONVERSATION_SORTS.filter(
                  (s) => s !== 'due' || supportTickets || sort === 'due'
                ).map((s) => (
                  <SelectItem key={s} value={s}>
                    {intl.formatMessage(SORT_LABELS[s])}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="flex items-center justify-between">
            <div>
              <Label htmlFor="view-shared">
                {intl.formatMessage({
                  id: 'admin.inbox.conversationViewDialog.sharedWithTheTeam',
                  defaultMessage: 'Shared with the team',
                })}
              </Label>
              <p className="text-xs text-muted-foreground">
                {intl.formatMessage({
                  id: 'admin.inbox.conversationViewDialog.offKeepsTheView',
                  defaultMessage: 'Off keeps the view visible only to you.',
                })}
              </p>
            </div>
            <Switch id="view-shared" checked={isShared} onCheckedChange={setIsShared} />
          </div>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {intl.formatMessage({
              id: 'admin.inbox.conversationViewDialog.cancel',
              defaultMessage: 'Cancel',
            })}
          </Button>
          <Button onClick={() => save.mutate()} disabled={!canSave}>
            {intl.formatMessage(
              save.isPending
                ? { id: 'admin.inbox.conversationViewDialog.saving', defaultMessage: 'Saving…' }
                : editing
                  ? {
                      id: 'admin.inbox.conversationViewDialog.saveChanges',
                      defaultMessage: 'Save changes',
                    }
                  : {
                      id: 'admin.inbox.conversationViewDialog.createView',
                      defaultMessage: 'Create view',
                    }
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
})

/** The value control for one fixed-field rule row — switches on the rule's
 *  field. Attribute rows render `AttributeRuleControls` instead. */
function RuleValue({
  rule,
  tags,
  teams,
  onChange,
}: {
  rule: FixedDraftRule
  tags: Array<{ id: string; name: string }>
  teams: Array<{ id: string; name: string }>
  onChange: (value: string) => void
}) {
  const intl = useOptionalIntl()
  if (rule.field === 'waiting') {
    return (
      <span className="flex-1 text-xs text-muted-foreground">
        {intl.formatMessage({
          id: 'admin.inbox.conversationViewDialog.isWaitingOnA',
          defaultMessage: 'is waiting on a reply',
        })}
      </span>
    )
  }
  const options: Array<{ value: string; label: string }> =
    rule.field === 'status'
      ? STATUS_OPTIONS.map((v) => ({ value: v, label: formatLabel(intl, STATUS_LABELS, v) }))
      : rule.field === 'priority'
        ? PRIORITY_OPTIONS.map((v) => ({ value: v, label: formatLabel(intl, PRIORITY_LABELS, v) }))
        : rule.field === 'assignee'
          ? ASSIGNEE_OPTIONS.map((o) => ({ value: o.value, label: intl.formatMessage(o.label) }))
          : rule.field === 'source'
            ? SOURCE_OPTIONS.map((v) => ({ value: v, label: v }))
            : rule.field === 'tag'
              ? tags.map((t) => ({ value: t.id, label: t.name }))
              : rule.field === 'kind'
                ? KIND_OPTIONS.map((o) => ({ value: o.value, label: intl.formatMessage(o.label) }))
                : rule.field === 'ticket_type'
                  ? TICKET_TYPES.map((t) => ({ value: t, label: ticketTypeLabel(t, intl) }))
                  : rule.field === 'ticket_status_category'
                    ? TICKET_STATUS_CATEGORIES.map((c) => ({
                        value: c,
                        label: intl.formatMessage(TICKET_CATEGORY_LABELS[c]),
                      }))
                    : rule.field === 'ticket_stage'
                      ? TICKET_STAGES.map((st) => ({
                          value: st,
                          label: intl.formatMessage(TICKET_STAGE_LABELS[st]),
                        }))
                      : rule.field === 'ticket_due'
                        ? ticketDueOptions(intl)
                        : teams.map((t) => ({ value: t.id, label: t.name }))

  const empty = options.length === 0
  // The due-date labels are sentences, already cased.
  const casing = rule.field === 'ticket_due' ? undefined : 'capitalize'
  return (
    <Select value={rule.value} onValueChange={onChange} disabled={empty}>
      <SelectTrigger className={cn('min-w-0 flex-1', casing)}>
        <SelectValue
          placeholder={
            empty
              ? intl.formatMessage({
                  id: 'admin.inbox.conversationViewDialog.noneAvailable',
                  defaultMessage: 'None available',
                })
              : intl.formatMessage({
                  id: 'admin.inbox.conversationViewDialog.choose',
                  defaultMessage: 'Choose…',
                })
          }
        />
      </SelectTrigger>
      <SelectContent>
        {options.map((o) => (
          <SelectItem key={o.value} value={o.value} className={casing}>
            {o.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

/** The operator + value controls for an attribute rule row: an operator
 *  picker scoped to the definition's field type, then (unless the operator is
 *  valueless) the same typed `AttributeValueInput` the macro/workflow editors
 *  use — option-id pickers for select/multi_select, a switch for checkbox,
 *  etc. Degrades to a bare operator picker with no value control when the key
 *  has no live definition (archived / unknown), same as the workflow
 *  condition editor's unknown-attribute fallback. */
function AttributeRuleControls({
  rule,
  attributes,
  onChange,
}: {
  rule: AttributeDraftRule
  attributes: ConversationAttributeItem[]
  onChange: (rule: AttributeDraftRule) => void
}) {
  const intl = useOptionalIntl()
  const def = attributes.find((d) => d.key === rule.key)
  const operators = def
    ? ATTRIBUTE_OPERATORS_BY_TYPE[def.fieldType]
    : (['is_set', 'is_empty'] as const)
  const needsValue = !VALUELESS_ATTRIBUTE_OPERATORS.has(rule.operator)

  const setOperator = (operator: ConversationAttributeOperator) =>
    onChange({
      ...rule,
      operator,
      value: VALUELESS_ATTRIBUTE_OPERATORS.has(operator) ? null : rule.value,
    })

  return (
    <>
      <Select
        value={rule.operator}
        onValueChange={(v) => setOperator(v as ConversationAttributeOperator)}
      >
        <SelectTrigger className={cn('shrink-0', needsValue ? 'w-36' : 'min-w-0 flex-1')}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {operators.map((op) => (
            <SelectItem key={op} value={op}>
              {ATTRIBUTE_OPERATOR_LABELS[op]}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {needsValue &&
        (def ? (
          <AttributeValueInput
            definition={def}
            value={rule.value}
            onChange={(value) => onChange({ ...rule, value })}
            className="min-w-0 flex-1"
          />
        ) : (
          <Input
            value={typeof rule.value === 'string' ? rule.value : ''}
            onChange={(e) => onChange({ ...rule, value: e.target.value })}
            placeholder={intl.formatMessage({
              id: 'admin.inbox.conversationViewDialog.value',
              defaultMessage: 'Value',
            })}
            className="h-8 min-w-0 flex-1 text-sm"
          />
        ))}
    </>
  )
}
