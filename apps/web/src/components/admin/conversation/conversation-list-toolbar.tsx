import { useOptionalIntl } from '@/components/ui/use-optional-intl'
import type { InboxOrder } from '@/lib/shared/conversation/field-sort'
import { fieldSortOptions, type SortAttribute } from './field-sort-options'
import { useState } from 'react'
import {
  BuildingOffice2Icon,
  CalendarDaysIcon,
  ChatBubbleOvalLeftIcon,
  FlagIcon,
  TicketIcon,
} from '@heroicons/react/24/solid'
import { ChevronDownIcon, PlusIcon } from '@heroicons/react/16/solid'
import type { Channel, ConversationPriority } from '@/lib/shared/conversation/types'
import { listChannelDescriptors } from '@/lib/shared/channels'
import type { InboxTriageFacet } from '@/lib/shared/inbox/items'
import {
  MAX_VIEW_RULES,
  type ConversationViewAttributeRule,
  CONVERSATION_SORTS,
  TERMLESS_CONVERSATION_SORTS,
} from '@/lib/shared/conversation/views'
import { PriorityMenuItems } from '@/components/admin/conversation/priority-control'
import { FilterChip } from '@/components/shared/filter-chip'
import { SortMenu } from '@/components/shared/sort-menu'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import {
  PRIORITY_LABELS,
  SORT_LABELS,
  STATUS_LABELS,
  STATUS_WORDS,
  ticketAnswerLabel,
} from './inbox-labels'

import { ticketOptionName } from '@/lib/shared/tickets'
import {
  AttributeRuleControls,
  defaultTicketRule,
  FIELD_OPERATOR_MESSAGES,
  fieldRule,
  findTicketField,
  type AttributeDraftRule,
  type TicketRuleType,
} from './field-rule-controls'
import { dateRuleSummary } from './date-rule-input'
import { isDateOperator, validDateTarget } from '@/lib/shared/conversation/date-rules'
import { Dialog, DialogContent, DialogTitle, DialogFooter } from '@/components/ui/dialog'

export interface DateFilter {
  attributes?: SortAttribute[]
  ticketTypes?: TicketRuleType[]
  fields: { key: string; label: string }[]
  rules: ConversationViewAttributeRule[]
  onChange: (rules: ConversationViewAttributeRule[]) => void
}

const TRIAGE_FACETS: readonly InboxTriageFacet[] = ['open', 'waiting', 'closed']

export interface CompanyFilter {
  companies: { id: string; name: string }[]
  value: string | undefined
  onChange: (companyId: string | undefined) => void
}

export interface ConversationListToolbarProps {
  /** Whether the list is a search: it decides the implicit sort and whether
   *  the term-scored sort is offered. */
  searching: boolean
  showRefinements: boolean
  facet: InboxTriageFacet
  onFacet: (value: InboxTriageFacet) => void
  priorityFilter: ConversationPriority | 'all'
  onPriorityFilter: (value: ConversationPriority | 'all') => void
  ticketTypeFilter?: string
  onTicketTypeFilter?: (id: string | undefined) => void
  ticketTypeOptions?: Array<{ id: string; name: string; icon: string | null; color: string }>
  channelFilter?: Channel
  onChannelFilter?: (value: Channel | undefined) => void
  dateFilter?: DateFilter
  companyFilter?: CompanyFilter
  sort: InboxOrder
  onSort: (value: InboxOrder) => void
}

/**
 * The list column's toolbar: a Sort menu, the status menu and one Filter menu
 * holding every other refinement, then a removable chip per active filter. It
 * wraps so nothing is clipped at the column edge.
 */
export function ConversationListToolbar({
  searching,
  showRefinements,
  facet,
  onFacet,
  priorityFilter,
  onPriorityFilter,
  ticketTypeFilter,
  onTicketTypeFilter,
  ticketTypeOptions,
  channelFilter,
  onChannelFilter,
  dateFilter,
  companyFilter,
  sort,
  onSort,
}: ConversationListToolbarProps) {
  const intl = useOptionalIntl()
  const [filterOpen, setFilterOpen] = useState(false)
  const [fieldDraft, setFieldDraft] = useState<AttributeDraftRule>()
  const ticketTypes = dateFilter?.ticketTypes ?? []
  const draftRule = fieldDraft && fieldRule(fieldDraft)
  function fieldLabel(rule: ConversationViewAttributeRule | AttributeDraftRule) {
    if (rule.field === 'attribute')
      return dateFilter?.fields.find((f) => f.key === rule.key)?.label ?? rule.key
    const type = ticketTypes.find((t) => t.id === rule.ticketTypeId)
    return type
      ? `${type.name} / ${findTicketField(ticketTypes, rule)?.label ?? rule.key}`
      : rule.key
  }
  function fieldSummary(rule: ConversationViewAttributeRule) {
    const { operator, value } = rule
    if (isDateOperator(operator)) return dateRuleSummary(intl, operator, value)
    const label = intl.formatMessage(FIELD_OPERATOR_MESSAGES[operator])
    if (operator === 'is_set' || operator === 'is_empty') return label
    const field = findTicketField(ticketTypes, rule)
    const answer = field && typeof value === 'string' ? ticketOptionName(field, value) : value
    return `${label} ${ticketAnswerLabel(intl, answer)}`
  }
  const sorts = searching ? CONVERSATION_SORTS : TERMLESS_CONVERSATION_SORTS
  const channels = listChannelDescriptors()
  const activeType = ticketTypeOptions?.find((t) => t.id === ticketTypeFilter)
  const activeCompany = companyFilter?.companies.find((c) => c.id === companyFilter.value)
  const activeChannel = channels.find((d) => d.id === channelFilter)

  const activeCount =
    (dateFilter?.rules.length ?? 0) +
    (priorityFilter !== 'all' ? 1 : 0) +
    (channelFilter ? 1 : 0) +
    (activeType ? 1 : 0) +
    (activeCompany ? 1 : 0)

  return (
    <div className="flex flex-wrap items-center gap-1.5 px-3 py-2">
      {/* Sort applies to every scope. Best match ranks a searched list by
          default and is offered only while a term is active. */}
      <SortMenu
        options={[
          ...sorts.map((s) => ({ value: s, label: intl.formatMessage(SORT_LABELS[s]) })),
          ...fieldSortOptions(dateFilter?.attributes ?? [], ticketTypes),
        ]}
        value={sort}
        onChange={(next) => onSort(next as InboxOrder)}
        formatLabel={(label) => intl.formatMessage(STATUS_WORDS.sortBy, { label })}
      />

      {showRefinements && (
        <>
          <DropdownMenu>
            <DropdownMenuTrigger render={<Button variant="outline" size="sm" />}>
              <span className="capitalize">
                {intl.formatMessage(facet === 'all' ? STATUS_WORDS.status : STATUS_LABELS[facet])}
              </span>
              <ChevronDownIcon className="size-3.5 text-muted-foreground" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start">
              <DropdownMenuItem onClick={() => onFacet('all')}>
                {intl.formatMessage({
                  id: 'admin.inbox.conversationListToolbar.all',
                  defaultMessage: 'All',
                })}
              </DropdownMenuItem>
              {TRIAGE_FACETS.map((f) => (
                <DropdownMenuItem key={f} onClick={() => onFacet(f)} className="capitalize">
                  {intl.formatMessage(STATUS_LABELS[f as Exclude<InboxTriageFacet, 'all'>])}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>

          <DropdownMenu open={filterOpen} onOpenChange={setFilterOpen}>
            <DropdownMenuTrigger
              render={<Button variant="outline" size="sm" className="border-dashed" />}
            >
              <PlusIcon className="size-3.5" />
              {intl.formatMessage({
                id: 'admin.inbox.conversationListToolbar.filter',
                defaultMessage: 'Filter',
              })}
              {activeCount > 0 && (
                <span className="rounded-full bg-primary/15 px-1.5 text-[11px] font-medium tabular-nums text-foreground">
                  {activeCount}
                </span>
              )}
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="w-44">
              <DropdownMenuSub>
                <DropdownMenuSubTrigger>
                  <FlagIcon className="size-4" />
                  {intl.formatMessage({
                    id: 'admin.inbox.conversationListToolbar.priority',
                    defaultMessage: 'Priority',
                  })}
                </DropdownMenuSubTrigger>
                <DropdownMenuSubContent>
                  <DropdownMenuItem onClick={() => onPriorityFilter('all')}>
                    {intl.formatMessage({
                      id: 'admin.inbox.conversationListToolbar.allPriorities',
                      defaultMessage: 'All priorities',
                    })}
                  </DropdownMenuItem>
                  <PriorityMenuItems
                    selected={priorityFilter === 'all' ? undefined : priorityFilter}
                    onSelect={onPriorityFilter}
                  />
                </DropdownMenuSubContent>
              </DropdownMenuSub>

              {onChannelFilter && (
                <DropdownMenuSub>
                  <DropdownMenuSubTrigger>
                    <ChatBubbleOvalLeftIcon className="size-4" />
                    {intl.formatMessage({
                      id: 'admin.inbox.conversationListToolbar.channel',
                      defaultMessage: 'Channel',
                    })}
                  </DropdownMenuSubTrigger>
                  <DropdownMenuSubContent>
                    <DropdownMenuItem onClick={() => onChannelFilter(undefined)}>
                      {intl.formatMessage({
                        id: 'admin.inbox.conversationListToolbar.anyChannel',
                        defaultMessage: 'Any channel',
                      })}
                    </DropdownMenuItem>
                    {channels.map((d) => (
                      <DropdownMenuItem key={d.id} onClick={() => onChannelFilter(d.id)}>
                        {d.label}
                      </DropdownMenuItem>
                    ))}
                  </DropdownMenuSubContent>
                </DropdownMenuSub>
              )}

              {ticketTypeOptions && onTicketTypeFilter && (
                <DropdownMenuSub>
                  <DropdownMenuSubTrigger>
                    <TicketIcon className="size-4" />
                    {intl.formatMessage({
                      id: 'admin.inbox.conversationListToolbar.type',
                      defaultMessage: 'Type',
                    })}
                  </DropdownMenuSubTrigger>
                  <DropdownMenuSubContent>
                    <DropdownMenuItem onClick={() => onTicketTypeFilter(undefined)}>
                      {intl.formatMessage({
                        id: 'admin.inbox.conversationListToolbar.allTypes',
                        defaultMessage: 'All types',
                      })}
                    </DropdownMenuItem>
                    {ticketTypeOptions.map((t) => (
                      <DropdownMenuItem key={t.id} onClick={() => onTicketTypeFilter(t.id)}>
                        <span aria-hidden>{t.icon}</span> {t.name}
                      </DropdownMenuItem>
                    ))}
                  </DropdownMenuSubContent>
                </DropdownMenuSub>
              )}

              {dateFilter &&
                dateFilter.rules.length < MAX_VIEW_RULES &&
                dateFilter.fields.map(({ key, label }) => (
                  <DropdownMenuItem
                    key={key}
                    onClick={() =>
                      setFieldDraft({ key, field: 'attribute', operator: 'before', value: 0 })
                    }
                  >
                    <CalendarDaysIcon className="size-4" />
                    {label}
                  </DropdownMenuItem>
                ))}

              {dateFilter &&
                dateFilter.rules.length < MAX_VIEW_RULES &&
                ticketTypes.map(
                  (type) =>
                    type.fields.length > 0 && (
                      <DropdownMenuSub key={type.id}>
                        <DropdownMenuSubTrigger>
                          <TicketIcon className="size-4" />
                          {type.name}
                        </DropdownMenuSubTrigger>
                        <DropdownMenuSubContent className="max-h-72 overflow-y-auto">
                          {type.fields.map((field) => (
                            <DropdownMenuItem
                              key={field.key}
                              onClick={() => setFieldDraft(defaultTicketRule(type.id, field))}
                            >
                              {field.label}
                            </DropdownMenuItem>
                          ))}
                        </DropdownMenuSubContent>
                      </DropdownMenuSub>
                    )
                )}
              {companyFilter && (
                <DropdownMenuSub>
                  <DropdownMenuSubTrigger>
                    <BuildingOffice2Icon className="size-4" />
                    {intl.formatMessage({
                      id: 'admin.inbox.conversationListToolbar.company',
                      defaultMessage: 'Company',
                    })}
                  </DropdownMenuSubTrigger>
                  <DropdownMenuSubContent className="max-h-72 overflow-y-auto">
                    <DropdownMenuItem onClick={() => companyFilter.onChange(undefined)}>
                      {intl.formatMessage({
                        id: 'admin.inbox.conversationListToolbar.allCompanies',
                        defaultMessage: 'All companies',
                      })}
                    </DropdownMenuItem>
                    {companyFilter.companies.map((co) => (
                      <DropdownMenuItem key={co.id} onClick={() => companyFilter.onChange(co.id)}>
                        {co.name}
                      </DropdownMenuItem>
                    ))}
                  </DropdownMenuSubContent>
                </DropdownMenuSub>
              )}
            </DropdownMenuContent>
          </DropdownMenu>

          {fieldDraft && dateFilter && (
            <Dialog
              open
              onOpenChange={(open) => {
                if (!open) setFieldDraft(undefined)
              }}
            >
              <DialogContent className="sm:max-w-md">
                <DialogTitle>{fieldLabel(fieldDraft)}</DialogTitle>
                <div className="flex flex-wrap items-center gap-2 [&>div]:basis-48">
                  <AttributeRuleControls
                    rule={fieldDraft}
                    attribute={
                      fieldDraft.field === 'attribute'
                        ? { fieldType: 'date', options: null }
                        : undefined
                    }
                    ticketTypes={ticketTypes}
                    onChange={setFieldDraft}
                  />
                </div>
                <DialogFooter>
                  <Button
                    disabled={
                      !draftRule ||
                      (isDateOperator(fieldDraft.operator) &&
                        !validDateTarget(fieldDraft.operator, fieldDraft.value))
                    }
                    onClick={() => {
                      if (draftRule) dateFilter.onChange([...dateFilter.rules, draftRule])
                      setFieldDraft(undefined)
                    }}
                  >
                    {intl.formatMessage({
                      id: 'admin.shell.dateRule.apply',
                      defaultMessage: 'Apply',
                    })}
                  </Button>
                </DialogFooter>
              </DialogContent>
            </Dialog>
          )}
          {dateFilter?.rules.map((rule, i) => (
            <FilterChip
              key={i}
              icon={rule.field === 'ticket_field' ? TicketIcon : CalendarDaysIcon}
              label={fieldLabel(rule)}
              valueId={rule.key}
              value={fieldSummary(rule)}
              onRemove={() =>
                dateFilter.onChange(dateFilter.rules.filter((_, index) => i !== index))
              }
            />
          ))}
          {priorityFilter !== 'all' && (
            <FilterChip
              icon={FlagIcon}
              label={intl.formatMessage({
                id: 'admin.inbox.conversationListToolbar.priority',
                defaultMessage: 'Priority',
              })}
              value={intl.formatMessage(PRIORITY_LABELS[priorityFilter])}
              valueId={priorityFilter}
              onRemove={() => onPriorityFilter('all')}
            />
          )}
          {activeChannel && onChannelFilter && (
            <FilterChip
              icon={ChatBubbleOvalLeftIcon}
              label={intl.formatMessage({
                id: 'admin.inbox.conversationListToolbar.channel',
                defaultMessage: 'Channel',
              })}
              value={activeChannel.label}
              valueId={activeChannel.id}
              onRemove={() => onChannelFilter(undefined)}
            />
          )}
          {activeType && onTicketTypeFilter && (
            <FilterChip
              icon={TicketIcon}
              label={intl.formatMessage({
                id: 'admin.inbox.conversationListToolbar.type',
                defaultMessage: 'Type',
              })}
              value={activeType.name}
              valueId={activeType.id}
              onRemove={() => onTicketTypeFilter(undefined)}
            />
          )}
        </>
      )}
      {/* A company filter narrows the list wherever it applies, so its chip
          shows and clears even where the other refinements are hidden. */}
      {activeCompany && companyFilter && (
        <FilterChip
          icon={BuildingOffice2Icon}
          label={intl.formatMessage({
            id: 'admin.inbox.conversationListToolbar.company',
            defaultMessage: 'Company',
          })}
          value={activeCompany.name}
          valueId={activeCompany.id}
          onRemove={() => companyFilter.onChange(undefined)}
        />
      )}
    </div>
  )
}
