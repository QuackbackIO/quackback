import { FormattedMessage, useIntl, type MessageDescriptor } from 'react-intl'
import { useState } from 'react'
import { FolderIcon, TagIcon, TrashIcon } from '@heroicons/react/24/outline'
import { cn } from '@/lib/shared/utils'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { FilterAddButton, FilterChip } from '@/components/shared/filter-chip'
import type { HelpCenterStatusFilter } from './use-help-center-filters'

interface Category {
  id: string
  name: string
}

interface HelpCenterActiveFiltersBarProps {
  status: HelpCenterStatusFilter
  category?: string
  /** Pre-built display label (e.g. "Parent › Child") — overrides the ID lookup. */
  categoryLabel?: string
  categories: ReadonlyArray<Category>
  showDeleted?: boolean
  onClearStatus: () => void
  onClearCategory: () => void
  onClearShowDeleted: () => void
  onClearAll: () => void
  onSetStatus: (status: 'draft' | 'published') => void
  onSetCategory: (categoryId: string) => void
}

const STATUS_WORDS: { id: 'draft' | 'published'; label: MessageDescriptor }[] = [
  {
    id: 'draft',
    label: {
      id: 'admin.helpCenter.activeFiltersBar.draft',
      defaultMessage: 'Draft',
    },
  },
  {
    id: 'published',
    label: {
      id: 'admin.helpCenter.activeFiltersBar.published',
      defaultMessage: 'Published',
    },
  },
]

const MENU_ITEM_CLASS = cn(
  'w-full flex items-center gap-2 px-2.5 py-1.5 text-[13px]',
  'text-foreground/80 hover:bg-muted/50 transition-colors'
)

export function HelpCenterActiveFiltersBar({
  status,
  category,
  categoryLabel,
  categories,
  showDeleted,
  onClearStatus,
  onClearCategory,
  onClearShowDeleted,
  onClearAll,
  onSetStatus,
  onSetCategory,
}: HelpCenterActiveFiltersBarProps) {
  const intl = useIntl()
  const STATUS_OPTIONS = STATUS_WORDS.map((option) => ({
    id: option.id,
    label: intl.formatMessage(option.label),
  }))
  const categoryName = category
    ? (categoryLabel ??
      categories.find((c) => c.id === category)?.name ??
      intl.formatMessage({
        id: 'admin.helpCenter.activeFiltersBar.category',
        defaultMessage: 'Category',
      }))
    : null

  const hasStatusFilter = status !== 'all'
  const hasCategoryFilter = !!categoryName

  const activeCount =
    (hasStatusFilter ? 1 : 0) + (hasCategoryFilter ? 1 : 0) + (showDeleted ? 1 : 0)

  if (activeCount === 0) return null

  return (
    <div className="mt-2 flex flex-wrap items-center gap-1.5">
      {hasStatusFilter && (
        <FilterChip
          icon={TagIcon}
          label={intl.formatMessage({
            id: 'admin.helpCenter.activeFiltersBar.status',
            defaultMessage: 'Status',
          })}
          value={(STATUS_OPTIONS.find((option) => option.id === status) ?? STATUS_OPTIONS[1]).label}
          valueId={status}
          onRemove={onClearStatus}
          onChange={(id) => onSetStatus(id as 'draft' | 'published')}
          options={STATUS_OPTIONS}
        />
      )}

      {hasCategoryFilter && (
        <FilterChip
          icon={FolderIcon}
          label={intl.formatMessage({
            id: 'admin.helpCenter.activeFiltersBar.category',
            defaultMessage: 'Category',
          })}
          value={categoryName!}
          valueId={category!}
          onRemove={onClearCategory}
          onChange={onSetCategory}
          options={categories.map((c) => ({ id: c.id, label: c.name }))}
        />
      )}

      {showDeleted && (
        <FilterChip
          icon={TrashIcon}
          label={intl.formatMessage({
            id: 'admin.helpCenter.activeFiltersBar.showing',
            defaultMessage: 'Showing',
          })}
          value="deleted"
          valueId="deleted"
          onRemove={onClearShowDeleted}
        />
      )}

      {activeCount > 1 && (
        <button
          type="button"
          onClick={onClearAll}
          className="ms-1 text-[13px] text-muted-foreground hover:text-foreground underline underline-offset-2"
        >
          <FormattedMessage
            id="admin.helpCenter.activeFiltersBar.clearAll"
            defaultMessage="Clear all"
          />
        </button>
      )}
    </div>
  )
}

// ---------------------------------------------------------------------------
// Filter popover
// ---------------------------------------------------------------------------

interface HelpCenterFilterButtonProps {
  canAddStatus: boolean
  canAddCategory: boolean
  categories: ReadonlyArray<Category>
  onSetStatus: (status: 'draft' | 'published') => void
  onSetCategory: (categoryId: string) => void
}

/** The Filter control that opens the status and category menu; lives in the list toolbar. */
export function HelpCenterFilterButton({
  canAddStatus,
  canAddCategory,
  categories,
  onSetStatus,
  onSetCategory,
}: HelpCenterFilterButtonProps) {
  const [open, setOpen] = useState(false)
  const [activeMenu, setActiveMenu] = useState<null | 'status' | 'category'>(null)

  const handleOpenChange = (o: boolean) => {
    setOpen(o)
    if (!o) setActiveMenu(null)
  }

  // With both filters set there is nothing left to add.
  if (!canAddStatus && !canAddCategory) return null

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild>
        <FilterAddButton />
      </PopoverTrigger>
      <PopoverContent align="start" className="w-44 p-0">
        <div className="py-1">
          {activeMenu === null && (
            <>
              {canAddStatus && (
                <button
                  type="button"
                  className={MENU_ITEM_CLASS}
                  onClick={() => setActiveMenu('status')}
                >
                  <TagIcon className="size-4 text-muted-foreground" />
                  <FormattedMessage
                    id="admin.helpCenter.activeFiltersBar.status2"
                    defaultMessage="Status"
                  />
                </button>
              )}
              {canAddCategory && (
                <button
                  type="button"
                  className={MENU_ITEM_CLASS}
                  onClick={() => setActiveMenu('category')}
                >
                  <FolderIcon className="size-4 text-muted-foreground" />
                  <FormattedMessage
                    id="admin.helpCenter.activeFiltersBar.category2"
                    defaultMessage="Category"
                  />
                </button>
              )}
            </>
          )}

          {activeMenu === 'status' &&
            STATUS_WORDS.map((opt) => (
              <button
                key={opt.id}
                type="button"
                className={MENU_ITEM_CLASS}
                onClick={() => {
                  onSetStatus(opt.id)
                  setOpen(false)
                }}
              >
                <FormattedMessage {...opt.label} />
              </button>
            ))}

          {activeMenu === 'category' && (
            <div className="max-h-[220px] overflow-y-auto">
              {categories.map((cat) => (
                <button
                  key={cat.id}
                  type="button"
                  className={MENU_ITEM_CLASS}
                  onClick={() => {
                    onSetCategory(cat.id)
                    setOpen(false)
                  }}
                >
                  <span dir="auto">{cat.name}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      </PopoverContent>
    </Popover>
  )
}
