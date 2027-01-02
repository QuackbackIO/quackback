import { isDateOperator, validDateTarget } from '@/lib/shared/conversation/date-rules'
import {
  fieldRule,
  AttributeRuleControls,
  defaultAttributeRule,
  defaultTicketRule,
  fieldValue,
  findTicketField,
  type AttributeDraftRule,
  type TicketRuleType,
} from './field-rule-controls'
import { type MessageDescriptor } from 'react-intl'
import { useOptionalIntl } from '@/components/ui/use-optional-intl'
import { memo, useEffect, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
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
  MAX_VIEW_RULES,
  type TermlessConversationSort,
  type ConversationViewDTO,
  type ConversationViewRule,
  type ConversationViewRuleField,
} from '@/lib/shared/conversation/views'
import { conversationViewFiltersSchema } from '@/lib/shared/conversation/view-rules'
import { TICKET_TYPES, TICKET_STATUS_CATEGORIES, TICKET_STAGES } from '@/lib/shared/db-types'
import { isFieldSort, type FieldSort } from '@/lib/shared/conversation/field-sort'
import { fieldSortOptions } from './field-sort-options'
import { ticketTypeLabel } from '@/components/admin/inbox/ticket-chips'
import {
  useConversationTagsWithCounts,
  useInboxTeams,
  useSupportTicketsEnabled,
} from '@/components/admin/conversation/inbox-nav-sidebar'
import type { ConversationAttributeItem } from '@/lib/client/queries/conversation-attributes'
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
type DraftRule = FixedDraftRule | AttributeDraftRule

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
    // team + tag depend on the loaded lists; the picker fills them in.
    default:
      return ''
  }
}

/** Seed a draft row from a saved rule (edit-open). */
function ruleToDraft(r: ConversationViewRule): DraftRule {
  if ('operator' in r) {
    return {
      ...r,
      value: r.value ?? null,
    }
  }
  return { field: r.field, value: String(r.value) }
}

/** Convert one draft row into the schema's rule shape, or null to drop it
 *  (an empty fixed-field value, an empty attribute key, or a value-required
 *  attribute operator with no value yet — same "not ready to save" semantics
 *  the pre-existing `r.value !== ''` filter used for fixed fields). */
function draftToRule(r: DraftRule): ConversationViewRule | null {
  if ('operator' in r) {
    return fieldRule(r)
  }
  if (r.value === '') return null
  return (r.field === 'waiting' ? { field: 'waiting', value: true } : r) as ConversationViewRule
}

interface Props {
  open: boolean
  onOpenChange: (open: boolean) => void
  attributes?: Pick<ConversationAttributeItem, 'key' | 'fieldType' | 'options' | 'label'>[]
  ticketTypes?: TicketRuleType[]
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
  attributes = [],
  ticketTypes = [],
  onSaved,
}: Props) {
  const intl = useOptionalIntl()
  const queryClient = useQueryClient()
  const { data: tags } = useConversationTagsWithCounts()
  const { data: teams } = useInboxTeams()
  const supportTickets = useSupportTicketsEnabled()
  // Ticket-only rule fields (§2.8) are hidden from the picker when the
  // workspace hasn't turned tickets on — an existing view already carrying
  // one still runs (the schema/translation don't gate on the flag), it just
  // can't be re-picked from a fresh row.
  const visibleFields = CONVERSATION_VIEW_RULE_FIELDS.filter(
    (f) => supportTickets || !(TICKET_VIEW_RULE_FIELDS as readonly string[]).includes(f)
  )

  const [name, setName] = useState('')
  const [rules, setRules] = useState<DraftRule[]>([])
  const fieldOptions = fieldSortOptions(attributes, supportTickets ? ticketTypes : [])
  const [sort, setSort] = useState<TermlessConversationSort | FieldSort | ''>('')
  const [isShared, setIsShared] = useState(true)

  // Seed from the edited view on open (or reset for a create).
  const archivedLabel = (rule: DraftRule) => {
    if (!('operator' in rule)) return
    const id =
      rule.field === 'attribute'
        ? `workspace.${rule.key}`
        : `ticket_type.${rule.ticketTypeId}.${rule.key}`
    return editing?.archivedFields?.find((field) => field.id === id)?.label
  }

  useEffect(() => {
    if (!open) return
    if (editing) {
      setName(editing.name)
      setRules(editing.filters.rules.map(ruleToDraft))
      const fieldSort = editing.filters.fieldSort
      setSort(isFieldSort(fieldSort) ? fieldSort : (editing.sort ?? ''))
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
        ...(isFieldSort(sort) && { fieldSort: sort }),
        rules: rules.map(draftToRule).filter((r): r is ConversationViewRule => r !== null),
      })
      if (!parsed.success) throw new Error('This view has an invalid rule')
      const filters = parsed.data
      const sortValue = sort === '' || isFieldSort(sort) ? null : sort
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

  const canSave =
    name.trim().length > 0 &&
    !save.isPending &&
    !rules.some((r) =>
      r.field === 'ticket_field'
        ? !fieldRule(r)
        : r.field === 'attribute' &&
          isDateOperator(r.operator) &&
          !validDateTarget(r.operator, r.value)
    )

  const setRuleField = (i: number, raw: string) =>
    setRules((rs) =>
      rs.map((r, j) => {
        if (j !== i) return r
        if (raw.startsWith('ticket:')) {
          const [, id, key] = raw.split(':')
          const field = ticketTypes.find((t) => t.id === id)?.fields.find((f) => f.key === key)
          return field && id ? defaultTicketRule(id, field) : r
        }
        if (raw.startsWith('attr:')) {
          const key = raw.slice(5)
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
    setRules((rs) => rs.map((r, j) => (j === i && !('operator' in r) ? { ...r, value } : r)))
  const setAttributeRule = (i: number, rule: AttributeDraftRule) =>
    setRules((rs) => rs.map((r, j) => (j === i ? rule : r)))
  const removeRule = (i: number) => setRules((rs) => rs.filter((_, j) => j !== i))
  const addRule = () =>
    setRules((rs) =>
      rs.length >= MAX_VIEW_RULES ? rs : [...rs, { field: 'status', value: 'open' }]
    )

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className={
          rules.some((r) => 'operator' in r && isDateOperator(r.operator))
            ? 'sm:max-w-xl'
            : 'sm:max-w-lg'
        }
      >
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
                <div
                  key={i}
                  className={cn(
                    'flex items-center gap-2',
                    'operator' in rule &&
                      isDateOperator(rule.operator) &&
                      'flex-wrap [&>div]:basis-48',
                    archivedLabel(rule) && 'flex-wrap'
                  )}
                >
                  <Select
                    value={'operator' in rule ? fieldValue(rule) : rule.field}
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
                            <SelectItem key={d.key} value={`attr:${d.key}`}>
                              {d.label}
                            </SelectItem>
                          ))}
                        </SelectGroup>
                      )}
                      {supportTickets &&
                        ticketTypes.map(
                          (type) =>
                            type.fields.length > 0 && (
                              <SelectGroup key={type.id}>
                                <SelectLabel>{type.name}</SelectLabel>
                                {type.fields.map((f) => (
                                  <SelectItem key={f.key} value={`ticket:${type.id}:${f.key}`}>
                                    {f.label}
                                  </SelectItem>
                                ))}
                              </SelectGroup>
                            )
                        )}
                      {/* A saved rule can reference an attribute key with no
                          live definition (archived, or authored before/after
                          this workspace's current registry) — inject a
                          selectable item so the trigger still displays it. */}
                      {'operator' in rule &&
                        (rule.field === 'attribute'
                          ? !attributes.some((d) => d.key === rule.key)
                          : !findTicketField(ticketTypes, rule)) && (
                          <SelectItem value={fieldValue(rule)}>
                            {archivedLabel(rule) ?? rule.key}
                          </SelectItem>
                        )}
                    </SelectContent>
                  </Select>
                  {'operator' in rule ? (
                    <AttributeRuleControls
                      rule={rule}
                      attribute={
                        rule.field === 'attribute'
                          ? attributes.find((d) => d.key === rule.key)
                          : undefined
                      }
                      ticketTypes={ticketTypes}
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
                  {archivedLabel(rule) && (
                    <p className="basis-full text-xs text-warning">
                      {intl.formatMessage(
                        {
                          id: 'admin.inbox.fieldArchived',
                          defaultMessage: 'Field archived: {fields}',
                        },
                        { fields: archivedLabel(rule) }
                      )}
                    </p>
                  )}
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
              value={
                isFieldSort(sort) && !fieldOptions.some((o) => o.value === sort)
                  ? 'recent'
                  : sort || 'recent'
              }
              onValueChange={(v) => setSort(v as TermlessConversationSort | FieldSort)}
            >
              <SelectTrigger id="view-sort" className="w-48">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {TERMLESS_CONVERSATION_SORTS.map((s) => (
                  <SelectItem key={s} value={s}>
                    {intl.formatMessage(SORT_LABELS[s])}
                  </SelectItem>
                ))}
                {fieldOptions.map(({ value, label }) => (
                  <SelectItem key={value} value={value}>
                    {label}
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
                      : teams.map((t) => ({ value: t.id, label: t.name }))

  const empty = options.length === 0
  return (
    <Select value={rule.value} onValueChange={onChange} disabled={empty}>
      <SelectTrigger className="min-w-0 flex-1 capitalize">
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
          <SelectItem key={o.value} value={o.value} className="capitalize">
            {o.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}
