import { FormattedMessage, useIntl } from 'react-intl'
import { M } from './category-form-dialog-messages'
import { Suspense, useState, useEffect, useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import {
  CategoryIcon,
  loadCategoryIconMap,
  useCategoryIconMap,
} from '@/components/help-center/category-icon'
import { SegmentMultiSelect } from '@/components/admin/segments/segment-multi-select'
import { cn } from '@/lib/shared/utils'
import { listSegmentsFn } from '@/lib/server/functions/admin'
import { useCreateCategory, useUpdateCategory } from '@/lib/client/mutations/help-center'
import { helpCenterQueries } from '@/lib/client/queries/help-center'
import {
  MAX_CATEGORY_DEPTH,
  collectDescendantIdsIncludingSelf,
  getCategoryDepth,
  getSubtreeMaxDepth,
} from '@/lib/shared/help-center-tree'
import { CategoryTranslationsSection } from './category-translations-section'
import type { KbCategoryId } from '@quackback/ids'

const DEFAULT_ICON = 'FolderIcon'

function iconLabel(key: string): string {
  return key
    .replace(/Icon$/, '')
    .replace(/([A-Z])/g, ' $1')
    .trim()
    .toLowerCase()
}

/** The picker's grid over the full icon set (loaded on demand), filtered by the search text. */
function IconPickerGrid({
  search,
  selected,
  onSelect,
}: {
  search: string
  selected: string
  onSelect: (key: string) => void
}) {
  const iconMap = useCategoryIconMap()
  const keys = useMemo(() => {
    const all = Object.keys(iconMap)
    const q = search.toLowerCase().trim()
    if (!q) return all
    return all.filter((k) => iconLabel(k).includes(q))
  }, [iconMap, search])

  return keys.map((key) => {
    const Icon = iconMap[key]
    return (
      <button
        key={key}
        type="button"
        title={iconLabel(key)}
        className={cn(
          'h-8 w-8 rounded-md flex items-center justify-center hover:bg-muted transition-colors',
          selected === key && 'bg-primary/15 ring-1 ring-inset ring-primary/30'
        )}
        onClick={() => onSelect(key)}
      >
        <Icon className="w-4 h-4" />
      </button>
    )
  })
}

interface CategoryFormDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  initialValues?: {
    id: KbCategoryId
    name: string
    description: string | null
    icon: string | null
    isPublic: boolean
    segmentIds: string[]
    parentId: KbCategoryId | null
  }
  /** Pre-selected parent when creating a new category (ignored if initialValues is set). */
  defaultParentId?: KbCategoryId | null
  onCreated?: (categoryId: string) => void
}

export function CategoryFormDialog({
  open,
  onOpenChange,
  initialValues,
  defaultParentId,
  onCreated,
}: CategoryFormDialogProps) {
  const intl = useIntl()
  const isEdit = !!initialValues
  const createCategory = useCreateCategory()
  const updateCategory = useUpdateCategory()

  const [icon, setIcon] = useState(DEFAULT_ICON)
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [isPublic, setIsPublic] = useState(true)
  const [segmentIds, setSegmentIds] = useState<string[]>([])
  const [parentId, setParentId] = useState<KbCategoryId | null>(null)
  const [iconPickerOpen, setIconPickerOpen] = useState(false)
  const [iconSearch, setIconSearch] = useState('')

  useEffect(() => {
    if (open) {
      // Fetch the picker's icon set now so it is ready when the picker opens.
      loadCategoryIconMap().catch(() => {})
      setIcon(initialValues?.icon || DEFAULT_ICON)
      setName(initialValues?.name || '')
      setDescription(initialValues?.description || '')
      setIsPublic(initialValues?.isPublic ?? true)
      setSegmentIds(initialValues?.segmentIds ?? [])
      setParentId(initialValues?.parentId ?? defaultParentId ?? null)
    }
  }, [open, initialValues, defaultParentId])

  const segmentsQuery = useQuery({
    queryKey: ['admin', 'segments'] as const,
    queryFn: () => listSegmentsFn(),
    staleTime: 60_000,
    enabled: open,
  })
  const segments = (segmentsQuery.data ?? []).map((s) => ({ id: s.id, name: s.name }))

  const { data: allCategories = [] } = useQuery({
    ...helpCenterQueries.categories(),
    enabled: open,
  })

  const eligibleParents = useMemo(() => {
    const flat = allCategories as Array<{
      id: string
      parentId: string | null
      name: string
      icon: string | null
      articleCount: number
    }>

    const excluded = new Set<string>()
    if (initialValues?.id) {
      for (const ex of collectDescendantIdsIncludingSelf(flat, initialValues.id)) {
        excluded.add(ex)
      }
    }

    const subtreeHeight = initialValues?.id ? getSubtreeMaxDepth(flat, initialValues.id) : 0

    return flat.filter((cat) => {
      if (excluded.has(cat.id)) return false
      const parentDepth = getCategoryDepth(flat, cat.id)
      return parentDepth + 1 + subtreeHeight <= MAX_CATEGORY_DEPTH - 1
    })
  }, [allCategories, initialValues?.id])

  const isPending = createCategory.isPending || updateCategory.isPending

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    // This dialog portals out of the article form, but React still bubbles the
    // submit through the component tree to that outer form.
    e.stopPropagation()
    const trimmedName = name.trim()
    const trimmedDesc = description.trim()
    if (!trimmedName) return

    if (isEdit) {
      await updateCategory.mutateAsync({
        id: initialValues.id,
        name: trimmedName,
        description: trimmedDesc || null,
        icon,
        isPublic,
        segmentIds: isPublic ? segmentIds : [],
        parentId,
      })
    } else {
      const result = await createCategory.mutateAsync({
        name: trimmedName,
        description: trimmedDesc || undefined,
        icon,
        isPublic,
        segmentIds: isPublic ? segmentIds : [],
        parentId,
      })
      onCreated?.(result.id)
    }
    onOpenChange(false)
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>
            {isEdit ? intl.formatMessage(M.editCategory) : intl.formatMessage(M.newCategory)}
          </DialogTitle>
          <DialogDescription>
            {isEdit
              ? intl.formatMessage(M.updateCategoryDetails)
              : intl.formatMessage(M.createANewHelp)}
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="category-name">
              <FormattedMessage {...M.name} />
            </Label>
            <div className="flex items-center gap-2">
              <Popover
                open={iconPickerOpen}
                onOpenChange={(o) => {
                  setIconPickerOpen(o)
                  if (!o) setIconSearch('')
                }}
              >
                <PopoverTrigger asChild>
                  <button
                    type="button"
                    className="h-9 w-9 rounded-md border border-border/50 flex items-center justify-center hover:bg-muted transition-colors shrink-0"
                  >
                    <CategoryIcon icon={icon} className="w-5 h-5" />
                  </button>
                </PopoverTrigger>
                <PopoverContent className="w-72 p-2" align="start">
                  <Input
                    placeholder={intl.formatMessage(M.searchIcons)}
                    value={iconSearch}
                    onChange={(e) => setIconSearch(e.target.value)}
                    className="mb-2 h-8 text-sm"
                  />
                  <div className="grid grid-cols-8 gap-1 max-h-[288px] overflow-y-auto">
                    <Suspense fallback={<div className="col-span-8 h-[288px]" />}>
                      <IconPickerGrid
                        search={iconSearch}
                        selected={icon}
                        onSelect={(key) => {
                          setIcon(key)
                          setIconPickerOpen(false)
                          setIconSearch('')
                        }}
                      />
                    </Suspense>
                  </div>
                </PopoverContent>
              </Popover>
              <Input
                id="category-name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={intl.formatMessage(M.eGGettingStarted)}
                required
                className="flex-1"
              />
            </div>
          </div>

          <div className="space-y-2">
            <Label htmlFor="category-description">
              <FormattedMessage {...M.description} />
            </Label>
            <Input
              id="category-description"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder={intl.formatMessage(M.optionalShortDescription)}
            />
          </div>

          <div className="space-y-2">
            <Label htmlFor="category-parent">
              <FormattedMessage {...M.parentCategory} />
            </Label>
            <Select
              value={parentId ?? '__none__'}
              onValueChange={(value) =>
                setParentId(value === '__none__' ? null : (value as KbCategoryId))
              }
            >
              <SelectTrigger id="category-parent">
                <SelectValue placeholder={intl.formatMessage(M.noParentTopLevel)} />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="__none__">
                  <FormattedMessage {...M.noParentTopLevel2} />
                </SelectItem>
                {eligibleParents.map((cat) => (
                  <SelectItem key={cat.id} value={cat.id}>
                    <span className="flex items-center gap-1.5">
                      <CategoryIcon icon={cat.icon} className="w-4 h-4 shrink-0" />
                      <span dir="auto">{cat.name}</span>
                    </span>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <p className="text-xs text-muted-foreground">
              <FormattedMessage
                id="admin.helpCenter.categoryFormDialog.maxDepth"
                defaultMessage={
                  'Maximum depth is {levels} levels. Parents that would exceed it are hidden.'
                }
                values={{ levels: MAX_CATEGORY_DEPTH }}
              />
            </p>
          </div>

          <div className="flex items-center justify-between">
            <div>
              <Label>
                <FormattedMessage {...M.public} />
              </Label>
              <p className="text-xs text-muted-foreground">
                <FormattedMessage {...M.visibleOnYourPublic} />
              </p>
            </div>
            <Switch checked={isPublic} onCheckedChange={setIsPublic} />
          </div>

          {isPublic && segments.length > 0 && (
            <div className="space-y-2">
              <Label>
                <FormattedMessage {...M.restrictToSegments} />{' '}
                <span className="text-muted-foreground font-normal">
                  <FormattedMessage {...M.optional} />
                </span>
              </Label>
              <p className="text-xs text-muted-foreground">
                <FormattedMessage {...M.leaveEmptyToShow} />
              </p>
              <SegmentMultiSelect
                segments={segments}
                value={segmentIds}
                onChange={setSegmentIds}
                ariaLabel={intl.formatMessage(M.segmentGate)}
              />
            </div>
          )}

          {isEdit && <CategoryTranslationsSection categoryId={initialValues.id} />}

          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              <FormattedMessage {...M.cancel} />
            </Button>
            <Button type="submit" disabled={isPending || !name.trim()}>
              {isPending
                ? isEdit
                  ? intl.formatMessage(M.saving)
                  : intl.formatMessage(M.creating)
                : isEdit
                  ? intl.formatMessage(M.save)
                  : intl.formatMessage(M.create)}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
