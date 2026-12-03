import { useState, useEffect } from 'react'
import { FormattedMessage, useIntl } from 'react-intl'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Label } from '@/components/ui/label'
import { SegmentMultiSelect } from '@/components/admin/segments/segment-multi-select'
import { cn } from '@/lib/shared/utils'
import {
  createChangelogCategoryFn,
  updateChangelogCategoryFn,
} from '@/lib/server/functions/changelog-categories'
import type { ChangelogCategory } from '@/lib/server/domains/changelog/changelog-category.types'
import { errorText } from '@/lib/client/error-text'

const PRESET_COLORS = [
  '#ef4444',
  '#f97316',
  '#eab308',
  '#22c55e',
  '#14b8a6',
  '#3b82f6',
  '#8b5cf6',
  '#ec4899',
  '#64748b',
  '#0f172a',
]

function randomColor(): string {
  return PRESET_COLORS[Math.floor(Math.random() * PRESET_COLORS.length)]
}

function ColorPickerGrid({
  selectedColor,
  onColorChange,
}: {
  selectedColor: string
  onColorChange: (color: string) => void
}) {
  return (
    <div className="grid grid-cols-5 gap-1.5">
      {PRESET_COLORS.map((c) => (
        <button
          key={c}
          type="button"
          className={cn(
            'h-6 w-6 rounded-full border-2 transition-colors',
            selectedColor.toLowerCase() === c.toLowerCase()
              ? 'border-foreground'
              : 'border-transparent'
          )}
          style={{ backgroundColor: c }}
          onClick={() => onColorChange(c)}
        />
      ))}
    </div>
  )
}

interface CategoryDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  category: ChangelogCategory | null
  segments: { id: string; name: string }[]
  onSaved: (saved: ChangelogCategory) => void
}

export function CategoryDialog({
  open,
  onOpenChange,
  category,
  segments,
  onSaved,
}: CategoryDialogProps) {
  const intl = useIntl()
  const [name, setName] = useState('')
  const [color, setColor] = useState('#6b7280')
  const [segmentIds, setSegmentIds] = useState<string[]>([])
  const [error, setError] = useState<string | null>(null)
  const [isSaving, setIsSaving] = useState(false)

  const isEdit = category !== null

  useEffect(() => {
    if (open) {
      if (category) {
        setName(category.name)
        setColor(category.color)
        setSegmentIds(category.segmentIds)
      } else {
        setName('')
        setColor(randomColor())
        setSegmentIds([])
      }
      setError(null)
    }
  }, [open, category])

  async function handleSave() {
    const trimmedName = name.trim()
    if (!trimmedName) {
      setError(
        intl.formatMessage({
          id: 'admin.settings.changelogSettings.labels.nameRequired',
          defaultMessage: 'Name is required',
        })
      )
      return
    }

    setIsSaving(true)
    setError(null)

    try {
      let saved: ChangelogCategory
      if (isEdit) {
        saved = await updateChangelogCategoryFn({
          data: { id: category.id, name: trimmedName, color, segmentIds },
        })
      } else {
        saved = await createChangelogCategoryFn({
          data: { name: trimmedName, color, segmentIds },
        })
      }
      onSaved(saved)
      onOpenChange(false)
    } catch (err) {
      setError(
        errorText(
          err,
          intl.formatMessage({
            id: 'admin.settings.changelogSettings.labels.saveFailed',
            defaultMessage: 'Failed to save label',
          })
        )
      )
    } finally {
      setIsSaving(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>
            {isEdit ? (
              <FormattedMessage
                id="admin.settings.changelogSettings.labels.editTitle"
                defaultMessage="Edit label"
              />
            ) : (
              <FormattedMessage
                id="admin.settings.changelogSettings.labels.createTitle"
                defaultMessage="Create label"
              />
            )}
          </DialogTitle>
        </DialogHeader>

        <div className="flex justify-center py-3 bg-muted/30 rounded-lg">
          <span
            className="inline-flex items-center px-3 py-0.5 rounded-md text-sm font-medium"
            style={{ backgroundColor: color + '20', color }}
            dir="auto"
          >
            {name.trim() ||
              intl.formatMessage({
                id: 'admin.settings.changelogSettings.labels.namePreview',
                defaultMessage: 'Label name',
              })}
          </span>
        </div>

        <div className="space-y-2">
          <Label htmlFor="category-name">
            <FormattedMessage
              id="admin.settings.changelogSettings.labels.name"
              defaultMessage="Name"
            />
          </Label>
          <Input
            id="category-name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            dir="auto"
            className="typed-field"
            placeholder={intl.formatMessage({
              id: 'admin.settings.changelogSettings.labels.namePlaceholder',
              defaultMessage: 'e.g. New, Improved, Fixed',
            })}
            maxLength={50}
          />
        </div>

        <div className="space-y-2">
          <Label>
            <FormattedMessage
              id="admin.settings.changelogSettings.labels.color"
              defaultMessage="Color"
            />
          </Label>
          <ColorPickerGrid selectedColor={color} onColorChange={setColor} />
        </div>

        {segments.length > 0 && (
          <div className="space-y-2">
            <Label>
              <FormattedMessage
                id="admin.settings.changelogSettings.labels.restrictToSegments"
                defaultMessage="Restrict to segments <muted>(optional)</muted>"
                values={{
                  muted: (chunks) => (
                    <span className="text-muted-foreground font-normal">{chunks}</span>
                  ),
                }}
              />
            </Label>
            <p className="text-xs text-muted-foreground">
              <FormattedMessage
                id="admin.settings.changelogSettings.labels.segmentsHint"
                defaultMessage="Leave empty to show this label to everyone."
              />
            </p>
            <SegmentMultiSelect
              segments={segments}
              value={segmentIds}
              onChange={setSegmentIds}
              ariaLabel={intl.formatMessage({
                id: 'admin.settings.changelogSettings.labels.segmentsLabel',
                defaultMessage: 'Segments that can see this label',
              })}
            />
          </div>
        )}

        {error && <p className="text-sm text-destructive">{error}</p>}

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={isSaving}>
            <FormattedMessage id="common.cancel" defaultMessage="Cancel" />
          </Button>
          <Button onClick={handleSave} disabled={isSaving}>
            {isSaving ? (
              <FormattedMessage
                id="admin.settings.changelogSettings.labels.saving"
                defaultMessage="Saving…"
              />
            ) : isEdit ? (
              <FormattedMessage
                id="admin.settings.changelogSettings.labels.saveChanges"
                defaultMessage="Save changes"
              />
            ) : (
              <FormattedMessage
                id="admin.settings.changelogSettings.labels.createTitle"
                defaultMessage="Create label"
              />
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
