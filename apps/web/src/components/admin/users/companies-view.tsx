import { useIntl, FormattedMessage, type MessageDescriptor } from 'react-intl'
import { useState } from 'react'
import {
  BuildingOffice2Icon,
  ChevronRightIcon,
  ArrowDownTrayIcon,
  BanknotesIcon,
  TagIcon,
} from '@heroicons/react/24/solid'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { EmptyState } from '@/components/shared/empty-state'
import { FilterAddButton, FilterChip } from '@/components/shared/filter-chip'
import { Skeleton } from '@/components/ui/skeleton'
import { Badge } from '@/components/ui/badge'
import { AdminListHeader } from '@/components/admin/admin-list-header'
import { NewButton } from '@/components/shared/new-button'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { MENU_LABEL } from '@/components/ui/menu'
import { cn } from '@/lib/shared/utils'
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
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { useDebouncedSearch } from '@/lib/client/hooks/use-debounced-search'
import { useInfiniteScroll } from '@/lib/client/hooks/use-infinite-scroll'
import { Spinner } from '@/components/shared/spinner'
import { useCompanyAttributes } from '@/lib/client/hooks/use-company-attributes-queries'
import { buildCompaniesExportUrl } from '@/lib/shared/company-filters'
import { createCompanyFn, type CompanyWithMemberCountDTO } from '@/lib/server/functions/companies'
import { toastError } from '@/lib/client/error-notice'
import { filterOperatorLabel } from './people-filter-words'
import { useFormatNumber, type NumberFormatter } from '@/components/ui/format-number'

/**
 * Render mrrCents as a whole-dollar currency amount in the page's language
 * (`useFormatNumber`), or a dash when unset.
 */
export function formatMonthlySpend(mrrCents: number | null, formatNumber: NumberFormatter): string {
  if (mrrCents == null) return '-'
  return formatNumber(mrrCents / 100, {
    style: 'currency',
    currency: 'USD',
    maximumFractionDigits: 0,
  })
}

/** Record-origin token: only the synced source (SDK or REST) is marked; the default, manual, shows nothing. */
export function SourceBadge({ source }: { source: 'api' | 'manual' }) {
  if (source === 'manual') return null
  return (
    <Badge variant="secondary" size="sm">
      <FormattedMessage id="admin.people.companies.sourceApi" defaultMessage="API" />
    </Badge>
  )
}

const MRR_OPERATORS = [
  { value: 'gte', label: 'at least' },
  { value: 'gt', label: 'more than' },
  { value: 'lte', label: 'at most' },
  { value: 'lt', label: 'less than' },
  { value: 'eq', label: 'exactly' },
]

const OP_LABELS: Record<string, string> = {
  eq: 'equals',
  neq: 'not equals',
  contains: 'contains',
  is_set: 'is set',
  is_not_set: 'is not set',
  gt: 'more than',
  gte: 'at least',
  lt: 'less than',
  lte: 'at most',
}

/** Split the encoded companyAttrs param into its parts. */
function splitParts(encoded?: string): string[] {
  return (encoded ?? '').split(',').filter(Boolean)
}

const STRING_FIELD_OPERATORS = [
  { value: 'eq', label: 'equals' },
  { value: 'neq', label: 'not equals' },
  { value: 'contains', label: 'contains' },
  { value: 'is_set', label: 'is set' },
  { value: 'is_not_set', label: 'is not set' },
]

/** One text/number/boolean predicate editor for a filter key. */
function FilterPredicateInput({
  attrKey,
  kind,
  onApply,
}: {
  attrKey: string
  kind: 'string' | 'number' | 'boolean'
  onApply: (encoded: string) => void
}) {
  const intl = useIntl()
  const isNumeric = kind === 'number'
  const isBool = kind === 'boolean'
  const operators = isNumeric
    ? MRR_OPERATORS
    : isBool
      ? [{ value: 'eq', label: 'is' }]
      : STRING_FIELD_OPERATORS
  const [op, setOp] = useState(operators[0].value)
  const [value, setValue] = useState(isBool ? 'true' : '')
  const isPresenceOp = op === 'is_set' || op === 'is_not_set'
  const canApply = isPresenceOp || !!value.trim()

  const apply = () => {
    if (!canApply) return
    onApply(`${attrKey}:${op}:${isPresenceOp ? '' : value.trim()}`)
  }

  return (
    <div className="p-2 space-y-2">
      <Select value={op} onValueChange={setOp}>
        <SelectTrigger size="sm">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {operators.map((o) => (
            <SelectItem key={o.value} value={o.value}>
              {filterOperatorLabel(intl, o.label)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {!isPresenceOp &&
        (isBool ? (
          <Select value={value} onValueChange={setValue}>
            <SelectTrigger size="sm">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="true">
                <FormattedMessage id="admin.people.companies.true" defaultMessage="True" />
              </SelectItem>
              <SelectItem value="false">
                <FormattedMessage id="admin.people.companies.false" defaultMessage="False" />
              </SelectItem>
            </SelectContent>
          </Select>
        ) : (
          <Input
            type={isNumeric ? 'number' : 'text'}
            className="h-7 text-xs"
            placeholder={
              isNumeric
                ? '0'
                : intl.formatMessage({
                    id: 'admin.people.companies.valuePlaceholder',
                    defaultMessage: 'value',
                  })
            }
            value={value}
            autoFocus={!isNumeric}
            onChange={(e) => setValue(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') apply()
            }}
          />
        ))}
      <Button size="sm" className="w-full h-7 text-xs" disabled={!canApply} onClick={apply}>
        <FormattedMessage id="admin.people.companies.apply" defaultMessage="Apply" />
      </Button>
    </div>
  )
}

/** The standard-column filter categories (plan/mrr handled specially by kind). */
const STANDARD_FILTER_CATEGORIES: {
  key: string
  label: MessageDescriptor
  kind: 'string' | 'number'
}[] = [
  {
    key: 'plan',
    label: { id: 'admin.people.companies.plan', defaultMessage: 'Plan' },
    kind: 'string',
  },
  {
    key: 'mrr',
    label: { id: 'admin.people.companies.monthlySpend', defaultMessage: 'Monthly spend' },
    kind: 'number',
  },
  {
    key: 'size',
    label: { id: 'admin.people.companies.size', defaultMessage: 'Size' },
    kind: 'string',
  },
  {
    key: 'industry',
    label: { id: 'admin.people.companies.industry', defaultMessage: 'Industry' },
    kind: 'string',
  },
]

/** The Filter control that opens the category menu; lives in the list toolbar. */
function AddCompanyFilterButton({
  companyAttrs,
  onChange,
}: {
  companyAttrs?: string
  onChange: (encoded: string | undefined) => void
}) {
  const intl = useIntl()
  const [open, setOpen] = useState(false)
  const [category, setCategory] = useState<{
    key: string
    label: string
    kind: 'string' | 'number' | 'boolean' | 'source'
  } | null>(null)
  const { data: companyAttributes } = useCompanyAttributes()

  const parts = splitParts(companyAttrs)
  const usedKeys = new Set(parts.map((p) => p.split(':')[0]))

  const close = () => {
    setOpen(false)
    setCategory(null)
  }

  const apply = (encoded: string) => {
    onChange([...parts, encoded].join(','))
    close()
  }

  const availableStandard = STANDARD_FILTER_CATEGORIES.filter((c) => !usedKeys.has(c.key))
  const sourceAvailable = !usedKeys.has('source')
  const availableCustom = (companyAttributes ?? []).filter((a) => !usedKeys.has(a.key))

  if (availableStandard.length === 0 && !sourceAvailable && availableCustom.length === 0) {
    return null
  }

  const attrKind = (type: string): 'string' | 'number' | 'boolean' =>
    type === 'number' || type === 'currency' || type === 'date'
      ? 'number'
      : type === 'boolean'
        ? 'boolean'
        : 'string'

  return (
    <Popover
      open={open}
      onOpenChange={(isOpen) => {
        setOpen(isOpen)
        if (!isOpen) setCategory(null)
      }}
    >
      <PopoverTrigger asChild>
        <FilterAddButton />
      </PopoverTrigger>
      <PopoverContent align="start" className="w-52 p-0">
        {category === null ? (
          <div className="py-1 max-h-[350px] overflow-y-auto">
            {availableStandard.map((cat) => (
              <button
                key={cat.key}
                type="button"
                onClick={() =>
                  setCategory({
                    key: cat.key,
                    label: intl.formatMessage(cat.label),
                    kind: cat.kind,
                  })
                }
                className="w-full flex items-center justify-between gap-2 px-2.5 py-1.5 text-[13px] text-start hover:bg-muted/50 transition-colors"
              >
                <span className="flex items-center gap-2">
                  {cat.key === 'mrr' ? (
                    <BanknotesIcon className="size-4 text-muted-foreground" />
                  ) : (
                    <TagIcon className="size-4 text-muted-foreground" />
                  )}
                  {intl.formatMessage(cat.label)}
                </span>
                <ChevronRightIcon className="rtl:-scale-x-100 size-3.5 text-muted-foreground" />
              </button>
            ))}
            {sourceAvailable && (
              <button
                type="button"
                onClick={() =>
                  setCategory({
                    key: 'source',
                    label: intl.formatMessage({
                      id: 'admin.people.companies.source',
                      defaultMessage: 'Source',
                    }),
                    kind: 'source',
                  })
                }
                className="w-full flex items-center justify-between gap-2 px-2.5 py-1.5 text-[13px] text-start hover:bg-muted/50 transition-colors"
              >
                <span className="flex items-center gap-2">
                  <TagIcon className="size-4 text-muted-foreground" />
                  <FormattedMessage id="admin.people.companies.source" defaultMessage="Source" />
                </span>
                <ChevronRightIcon className="rtl:-scale-x-100 size-3.5 text-muted-foreground" />
              </button>
            )}
            {availableCustom.length > 0 && (
              <>
                <div className="border-b border-border/30 my-1" />
                <div className="px-2.5 py-1 text-xs font-semibold text-muted-foreground">
                  <FormattedMessage
                    id="admin.people.companies.customAttributes"
                    defaultMessage="Custom attributes"
                  />
                </div>
                {availableCustom.map((attr) => (
                  <button
                    key={attr.key}
                    type="button"
                    onClick={() =>
                      setCategory({ key: attr.key, label: attr.label, kind: attrKind(attr.type) })
                    }
                    className="w-full flex items-center justify-between gap-2 px-2.5 py-1.5 text-[13px] text-start hover:bg-muted/50 transition-colors"
                  >
                    <span className="flex items-center gap-2">
                      <TagIcon className="size-4 text-muted-foreground" />
                      {attr.label}
                    </span>
                    <ChevronRightIcon className="rtl:-scale-x-100 size-3.5 text-muted-foreground" />
                  </button>
                ))}
              </>
            )}
          </div>
        ) : (
          <div>
            <button
              type="button"
              onClick={() => setCategory(null)}
              className="w-full flex items-center gap-2 px-2.5 py-1.5 text-xs text-muted-foreground hover:text-foreground border-b border-border/50"
            >
              <ChevronRightIcon className="rtl:-scale-x-100 h-2.5 w-2.5 rotate-180" />
              {category.label}
            </button>
            {category.kind === 'source' ? (
              <div className="py-1">
                {(['api', 'manual'] as const).map((source) => (
                  <button
                    key={source}
                    type="button"
                    onClick={() => apply(`source:eq:${source}`)}
                    className="w-full flex items-center gap-2 px-2.5 py-1.5 text-[13px] hover:bg-muted/50 transition-colors"
                  >
                    {source === 'api'
                      ? intl.formatMessage({
                          id: 'admin.people.companies.sourceApi',
                          defaultMessage: 'API',
                        })
                      : intl.formatMessage({
                          id: 'admin.people.companies.sourceManual',
                          defaultMessage: 'Manual',
                        })}
                  </button>
                ))}
              </div>
            ) : (
              <FilterPredicateInput attrKey={category.key} kind={category.kind} onApply={apply} />
            )}
          </div>
        )}
      </PopoverContent>
    </Popover>
  )
}

function CompanyFiltersBar({
  companyAttrs,
  onChange,
}: {
  companyAttrs?: string
  onChange: (encoded: string | undefined) => void
}) {
  const intl = useIntl()
  const parts = splitParts(companyAttrs)
  if (parts.length === 0) return null

  const removePart = (part: string) => {
    const remaining = parts.filter((p) => p !== part)
    onChange(remaining.length > 0 ? remaining.join(',') : undefined)
  }

  return (
    <div className="flex flex-wrap gap-1 items-center">
      {parts.map((part) => {
        const [key, op, ...rest] = part.split(':')
        if (!key || !op) return null
        const value = rest.join(':')
        const opLabel = filterOperatorLabel(intl, OP_LABELS[op] ?? op)
        const label =
          key === 'mrr'
            ? intl.formatMessage({
                id: 'admin.people.companies.chipSpend',
                defaultMessage: 'Spend:',
              })
            : key === 'plan'
              ? intl.formatMessage({
                  id: 'admin.people.companies.chipPlan',
                  defaultMessage: 'Plan:',
                })
              : `${key}:`
        const display =
          op === 'is_set' || op === 'is_not_set'
            ? opLabel
            : key === 'plan' && op === 'eq'
              ? value
              : `${opLabel} ${value}`
        return (
          <FilterChip
            key={part}
            icon={key === 'mrr' ? BanknotesIcon : TagIcon}
            label={label}
            value={display}
            valueId={part}
            onRemove={() => removePart(part)}
          />
        )
      })}
      {parts.length > 1 && (
        <button
          type="button"
          onClick={() => onChange(undefined)}
          className="text-xs text-muted-foreground hover:text-foreground px-2 py-1 rounded hover:bg-muted/50 transition-colors"
        >
          <FormattedMessage id="admin.people.companies.clearAll" defaultMessage="Clear all" />
        </button>
      )}
    </div>
  )
}

function NewCompanyDialog({
  open,
  onOpenChange,
  onCreated,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  onCreated: (id: string) => void
}) {
  const intl = useIntl()
  const queryClient = useQueryClient()
  const [name, setName] = useState('')
  const [domain, setDomain] = useState('')

  const create = useMutation({
    mutationFn: () =>
      createCompanyFn({ data: { name: name.trim(), domain: domain.trim() || null } }),
    onSuccess: async (company) => {
      await queryClient.invalidateQueries({ queryKey: ['admin', 'companies'] })
      onOpenChange(false)
      setName('')
      setDomain('')
      onCreated(company.id)
    },
    onError: (error) => {
      toastError(
        error,
        intl.formatMessage({
          id: 'admin.people.companies.createFailed',
          defaultMessage: 'Failed to create company',
        })
      )
    },
  })

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>
            <FormattedMessage id="admin.people.companies.newCompany" defaultMessage="New company" />
          </DialogTitle>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault()
            if (name.trim()) create.mutate()
          }}
        >
          <div className="space-y-1.5">
            <Label htmlFor="company-name">
              <FormattedMessage id="admin.people.companies.name" defaultMessage="Name" />
            </Label>
            <Input
              id="company-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={intl.formatMessage({
                id: 'admin.people.companies.namePlaceholder',
                defaultMessage: 'Acme Inc',
              })}
              required
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="company-domain">
              <FormattedMessage
                id="admin.people.companies.domain"
                defaultMessage="Email domain <muted>(optional)</muted>"
                values={{
                  muted: (chunks) => (
                    <span className="text-muted-foreground font-normal">{chunks}</span>
                  ),
                }}
              />
            </Label>
            <Input
              id="company-domain"
              value={domain}
              onChange={(e) => setDomain(e.target.value)}
              placeholder="acme.com"
            />
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
              disabled={create.isPending}
            >
              <FormattedMessage id="admin.people.companies.cancel" defaultMessage="Cancel" />
            </Button>
            <Button type="submit" disabled={!name.trim() || create.isPending}>
              {create.isPending
                ? intl.formatMessage({
                    id: 'admin.people.companies.creating',
                    defaultMessage: 'Creating…',
                  })
                : intl.formatMessage({
                    id: 'admin.people.companies.create',
                    defaultMessage: 'Create company',
                  })}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

interface CompaniesViewProps {
  companies: CompanyWithMemberCountDTO[] | undefined
  isLoading: boolean
  /** More pages available beyond what's currently loaded. */
  hasMore?: boolean
  /** A next-page fetch is in flight. */
  isLoadingMore?: boolean
  /** Load the next keyset page. */
  onLoadMore?: () => void
  /** Directory-wide company total for the count line (independent of the
   *  loaded page count). Falls back to the loaded count when unset. */
  totalCount?: number
  search?: string
  onSearchChange: (value: string | undefined) => void
  companyAttrs?: string
  onCompanyAttrsChange: (encoded: string | undefined) => void
  onSelectCompany: (id: string) => void
  canManage: boolean
}

export function CompaniesView({
  companies,
  isLoading,
  hasMore = false,
  isLoadingMore = false,
  onLoadMore,
  totalCount,
  search,
  onSearchChange,
  companyAttrs,
  onCompanyAttrsChange,
  onSelectCompany,
  canManage,
}: CompaniesViewProps) {
  const formatNumber = useFormatNumber()
  const intl = useIntl()
  const [createOpen, setCreateOpen] = useState(false)
  const { value: searchValue, setValue: setSearchValue } = useDebouncedSearch({
    externalValue: search,
    onChange: (value) => onSearchChange(value),
  })
  const loadMoreRef = useInfiniteScroll({
    hasMore,
    isFetching: isLoading || isLoadingMore,
    onLoadMore: () => onLoadMore?.(),
    rootMargin: '0px',
    threshold: 0.1,
  })

  // Count line prefers the directory-wide total; without it, the loaded count.
  const total = totalCount ?? companies?.length ?? 0
  const hasActiveFilters = !!(search || companyAttrs)

  return (
    <div className="max-w-5xl w-full">
      <AdminListHeader
        searchValue={searchValue}
        onSearchChange={setSearchValue}
        searchPlaceholder={intl.formatMessage({
          id: 'admin.people.companies.search',
          defaultMessage: 'Search companies…',
        })}
        filters={
          <AddCompanyFilterButton companyAttrs={companyAttrs} onChange={onCompanyAttrsChange} />
        }
        action={
          <>
            <Button variant="outline" size="sm" asChild>
              <a href={buildCompaniesExportUrl(search, companyAttrs)} download>
                <ArrowDownTrayIcon className="h-3.5 w-3.5" />
                <FormattedMessage id="admin.people.companies.export" defaultMessage="Export CSV" />
              </a>
            </Button>
            {canManage && (
              <NewButton noun="company" onClick={() => setCreateOpen(true)}>
                <FormattedMessage
                  id="admin.people.companies.newCompany"
                  defaultMessage="New company"
                />
              </NewButton>
            )}
          </>
        }
      >
        <div className="mt-2 empty:hidden">
          <CompanyFiltersBar companyAttrs={companyAttrs} onChange={onCompanyAttrsChange} />
        </div>

        <div className="mt-2 text-xs text-muted-foreground">
          <FormattedMessage
            id="admin.people.companies.total"
            defaultMessage={'{count, plural, one {# company} other {# companies}}'}
            values={{ count: total }}
          />
        </div>
      </AdminListHeader>

      <div className="p-3">
        {isLoading ? (
          <div className="overflow-hidden divide-y divide-border/50 border-y border-t-transparent border-border/50">
            {Array.from({ length: 6 }).map((_, i) => (
              <div key={i} className="flex items-center gap-3 p-3">
                <Skeleton className="h-9 w-9 rounded-lg shrink-0" />
                <div className="flex-1">
                  <Skeleton className="h-4 w-40 mb-1.5" />
                  <Skeleton className="h-3 w-28" />
                </div>
                <Skeleton className="h-3 w-16" />
              </div>
            ))}
          </div>
        ) : !companies || companies.length === 0 ? (
          <div className="rounded-xl overflow-hidden shadow-sm bg-card border border-border/50">
            <EmptyState
              icon={BuildingOffice2Icon}
              title={
                hasActiveFilters
                  ? intl.formatMessage({
                      id: 'admin.people.companies.emptyFilteredTitle',
                      defaultMessage: 'No companies match your filters',
                    })
                  : intl.formatMessage({
                      id: 'admin.people.companies.emptyTitle',
                      defaultMessage: 'No companies yet',
                    })
              }
              description={
                hasActiveFilters
                  ? intl.formatMessage({
                      id: 'admin.people.companies.emptyFiltered',
                      defaultMessage: "Try adjusting your filters to find what you're looking for.",
                    })
                  : intl.formatMessage({
                      id: 'admin.people.companies.empty',
                      defaultMessage:
                        'Companies appear here when users are linked to one, via the API or an agent.',
                    })
              }
              action={
                hasActiveFilters ? (
                  <button
                    type="button"
                    onClick={() => {
                      onSearchChange(undefined)
                      onCompanyAttrsChange(undefined)
                    }}
                    className="text-sm text-primary hover:underline"
                  >
                    <FormattedMessage
                      id="admin.people.companies.clearFilters"
                      defaultMessage="Clear filters"
                    />
                  </button>
                ) : undefined
              }
              className="py-12"
            />
          </div>
        ) : (
          <div className="overflow-hidden divide-y divide-border/50 border-y border-t-transparent border-border/50">
            {/* Column header */}
            <div className="hidden sm:flex items-center gap-3 px-3 py-2">
              <div className="h-9 w-9 shrink-0" aria-hidden="true" />
              <span className={cn('min-w-0 flex-1', MENU_LABEL)}>
                <FormattedMessage id="admin.people.companies.company" defaultMessage="Company" />
              </span>
              <span className={cn('w-24 text-start', MENU_LABEL)}>
                <FormattedMessage id="admin.people.companies.plan" defaultMessage="Plan" />
              </span>
              <span className={cn('w-28 whitespace-nowrap text-end', MENU_LABEL)}>
                <FormattedMessage
                  id="admin.people.companies.monthlySpend"
                  defaultMessage="Monthly spend"
                />
              </span>
              <span className={cn('w-16 text-end', MENU_LABEL)}>
                <FormattedMessage id="admin.people.companies.users" defaultMessage="Users" />
              </span>
              <span className={cn('w-16 text-end', MENU_LABEL)}>
                <FormattedMessage id="admin.people.companies.source" defaultMessage="Source" />
              </span>
            </div>
            {companies.map((company) => (
              <button
                key={company.id}
                type="button"
                onClick={() => onSelectCompany(company.id)}
                className="w-full flex items-center gap-3 px-3 py-2.5 text-start hover:bg-muted/40 transition-colors"
              >
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-muted">
                  <BuildingOffice2Icon className="h-4.5 w-4.5 text-muted-foreground" />
                </div>
                <div className="flex-1 min-w-0">
                  <div className="truncate text-sm font-medium text-foreground" dir="auto">
                    {company.name}
                  </div>
                  <div className="truncate text-xs text-muted-foreground" dir="auto">
                    {company.domain ??
                      intl.formatMessage({
                        id: 'admin.people.companies.noDomain',
                        defaultMessage: 'No domain',
                      })}
                  </div>
                </div>
                <span className="w-24 shrink-0 hidden sm:block">
                  {company.plan ? (
                    <span
                      className="inline-flex items-center rounded-full bg-primary/10 px-2 py-0.5 text-[11px] font-medium text-primary"
                      dir="auto"
                    >
                      {company.plan}
                    </span>
                  ) : (
                    <span className="text-xs text-muted-foreground/60">-</span>
                  )}
                </span>
                <span
                  className={cn(
                    'w-28 shrink-0 text-end text-xs tabular-nums hidden sm:block',
                    company.mrrCents == null ? 'text-muted-foreground/60' : 'text-foreground'
                  )}
                >
                  {formatMonthlySpend(company.mrrCents, formatNumber)}
                </span>
                <span className="w-16 shrink-0 text-end text-xs tabular-nums text-muted-foreground">
                  {company.memberCount}
                </span>
                <span className="w-16 shrink-0 text-end hidden sm:block">
                  <SourceBadge source={company.source} />
                </span>
              </button>
            ))}
          </div>
        )}

        {hasMore && (
          <div ref={loadMoreRef} className="pt-3 flex justify-center">
            {isLoadingMore ? (
              <Spinner />
            ) : (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => onLoadMore?.()}
                className="text-muted-foreground"
              >
                <FormattedMessage id="admin.people.companies.loadMore" defaultMessage="Load more" />
              </Button>
            )}
          </div>
        )}
      </div>

      <NewCompanyDialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        onCreated={onSelectCompany}
      />
    </div>
  )
}
