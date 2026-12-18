import { errorText } from '@/lib/client/error-text'
import { FormattedMessage, useIntl } from 'react-intl'
import { useState, useEffect, useTransition, type ReactNode } from 'react'
import { useRouter } from '@tanstack/react-router'
import { useMutation } from '@tanstack/react-query'
import { EyeSlashIcon, GlobeAltIcon, TagIcon } from '@heroicons/react/24/solid'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { Radio } from '@base-ui/react/radio'
import { RadioGroup } from '@/components/ui/radio-group'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { ConfirmDialog } from '@/components/shared/confirm-dialog'
import { ColorPickerGrid, ColorHexInput, randomColor } from '@/components/shared/color-picker'
import { SettingsCard } from '@/components/admin/settings/settings-card'
import { SettingsPage } from '@/components/admin/settings/settings-page'
import { RowDot, SettingsList, SettingsListRow } from '@/components/admin/settings/settings-list'
import { AiBackfillCard } from '@/components/admin/settings/tags/ai-backfill-card'
import { EmptyState } from '@/components/shared/empty-state'
import { NewButton } from '@/components/shared/new-button'
import { Badge } from '@/components/ui/badge'
import { AUTOSAVE } from '@/lib/client/autosave'
import { cn } from '@/lib/shared/utils'
import type { Board, PostTag } from '@/lib/shared/db-types'
import { createPostTagFn, updatePostTagFn, deletePostTagFn } from '@/lib/server/functions/post-tags'
import { toastError } from '@/lib/client/error-notice'

function ColorPickerPopover({
  color,
  onColorChange,
  trigger,
}: {
  color: string
  onColorChange: (color: string) => void
  trigger: ReactNode
}) {
  return (
    <Popover>
      <PopoverTrigger asChild>{trigger}</PopoverTrigger>
      <PopoverContent className="w-auto p-2 space-y-2" align="start">
        <ColorPickerGrid selectedColor={color} onColorChange={onColorChange} />
        <ColorHexInput color={color} onColorChange={onColorChange} />
      </PopoverContent>
    </Popover>
  )
}

// ============================================================================
// PostTag Dialog (Create + Edit)
// ============================================================================

interface TagDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  tag: PostTag | null
  onSaved: (saved: PostTag) => void
}

function TagDialog({ open, onOpenChange, tag, onSaved }: TagDialogProps) {
  const intl = useIntl()
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [color, setColor] = useState('#6b7280')
  const [isPublic, setIsPublic] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [isSaving, setIsSaving] = useState(false)

  const isEdit = tag !== null

  useEffect(() => {
    if (open) {
      if (tag) {
        setName(tag.name)
        setDescription(tag.description ?? '')
        setColor(tag.color)
        setIsPublic(tag.isPublic)
      } else {
        setName('')
        setDescription('')
        setColor(randomColor())
        setIsPublic(true)
      }
      setError(null)
    }
  }, [open, tag])

  async function handleSave() {
    const trimmedName = name.trim()
    if (!trimmedName) {
      setError(
        intl.formatMessage({
          id: 'admin.settings.channels.tagList.nameRequired',
          defaultMessage: 'Name is required',
        })
      )
      return
    }
    if (trimmedName.length > 50) {
      setError(
        intl.formatMessage({
          id: 'admin.settings.channels.tagList.nameTooLong',
          defaultMessage: 'Name must be 50 characters or less',
        })
      )
      return
    }
    if (!/^#[0-9A-Fa-f]{6}$/.test(color)) {
      setError(
        intl.formatMessage({
          id: 'admin.settings.channels.tagList.invalidColor',
          defaultMessage: 'Invalid color format',
        })
      )
      return
    }

    setIsSaving(true)
    setError(null)

    try {
      let saved: PostTag
      if (isEdit) {
        saved = await updatePostTagFn({
          data: {
            id: tag.id,
            name: trimmedName,
            color,
            description: description.trim() || null,
            isPublic,
          },
        })
      } else {
        saved = await createPostTagFn({
          data: {
            name: trimmedName,
            color,
            description: description.trim() || undefined,
            isPublic,
          },
        })
      }
      onSaved(saved)
      onOpenChange(false)
    } catch (err) {
      setError(
        errorText(
          err,
          intl.formatMessage({
            id: 'admin.settings.channels.tagList.saveFailed',
            defaultMessage: 'Failed to save tag',
          })
        )
      )
    } finally {
      setIsSaving(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md" aria-describedby="tag-dialog-desc">
        <form
          onSubmit={(e) => {
            e.preventDefault()
            void handleSave()
          }}
        >
          <DialogHeader>
            <DialogTitle>
              {isEdit
                ? intl.formatMessage({
                    id: 'admin.settings.channels.tagList.editTitle',
                    defaultMessage: 'Edit tag',
                  })
                : intl.formatMessage({
                    id: 'admin.settings.channels.tagList.newTitle',
                    defaultMessage: 'New tag',
                  })}
            </DialogTitle>
            <DialogDescription id="tag-dialog-desc">
              <FormattedMessage
                id="admin.settings.channels.tagList.dialogDescription"
                defaultMessage="Label posts for filtering. Visible on the portal unless marked internal."
              />
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4 py-4">
            <div className="space-y-2">
              <Label htmlFor="tag-name">
                <FormattedMessage id="admin.settings.channels.tagList.name" defaultMessage="Name" />
              </Label>
              <div className="flex items-center gap-2">
                <ColorPickerPopover
                  color={color}
                  onColorChange={setColor}
                  trigger={
                    <button
                      type="button"
                      className="h-9 w-9 rounded-full border border-border shrink-0 hover:ring-2 hover:ring-offset-1 hover:ring-muted-foreground/50 focus-visible:ring-2 focus-visible:ring-ring"
                      style={{ backgroundColor: color }}
                      aria-label={intl.formatMessage({
                        id: 'admin.settings.channels.tagList.color',
                        defaultMessage: 'Color',
                      })}
                      title={intl.formatMessage({
                        id: 'admin.settings.channels.tagList.changeColor',
                        defaultMessage: 'Change color',
                      })}
                    />
                  }
                />
                <Input
                  id="tag-name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder={intl.formatMessage({
                    id: 'admin.settings.channels.tagList.namePlaceholder',
                    defaultMessage: 'e.g. bug, enhancement, design',
                  })}
                  maxLength={50}
                  autoFocus
                  className="flex-1 min-w-0"
                />
              </div>
            </div>

            <div className="space-y-2">
              <Label id="tag-visibility-label">
                <FormattedMessage
                  id="admin.settings.channels.tagList.visibility"
                  defaultMessage="Visibility"
                />
              </Label>
              <RadioGroup
                value={isPublic ? 'portal' : 'internal'}
                onValueChange={(value) => setIsPublic(value === 'portal')}
                aria-labelledby="tag-visibility-label"
                className="grid grid-cols-1 gap-2 sm:grid-cols-2"
              >
                <VisibilityCard
                  value="portal"
                  label={intl.formatMessage({
                    id: 'admin.settings.channels.tagList.portal',
                    defaultMessage: 'Portal',
                  })}
                  description={intl.formatMessage({
                    id: 'admin.settings.channels.tagList.portalDescription',
                    defaultMessage: 'Shown on the public portal',
                  })}
                  icon={<GlobeAltIcon className="h-3.5 w-3.5" />}
                />
                <VisibilityCard
                  value="internal"
                  label={intl.formatMessage({
                    id: 'admin.settings.channels.tagList.internal',
                    defaultMessage: 'Internal',
                  })}
                  description={intl.formatMessage({
                    id: 'admin.settings.channels.tagList.internalDescription',
                    defaultMessage: 'Hidden from the portal',
                  })}
                  icon={<EyeSlashIcon className="h-3.5 w-3.5" />}
                />
              </RadioGroup>
            </div>

            <div className="space-y-2">
              <Label htmlFor="tag-desc">
                <FormattedMessage
                  id="admin.settings.channels.tagList.descriptionOptional"
                  defaultMessage="Description <muted>(optional)</muted>"
                  values={{
                    muted: (chunks) => (
                      <span className="text-muted-foreground font-normal">{chunks}</span>
                    ),
                  }}
                />
              </Label>
              <Textarea
                id="tag-desc"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder={intl.formatMessage({
                  id: 'admin.settings.channels.tagList.descriptionPlaceholder',
                  defaultMessage: 'When to use this tag',
                })}
                rows={2}
                maxLength={200}
              />
            </div>

            {error && <p className="text-sm text-destructive">{error}</p>}
          </div>

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
              disabled={isSaving}
            >
              <FormattedMessage
                id="admin.settings.channels.tagList.cancel"
                defaultMessage="Cancel"
              />
            </Button>
            <Button type="submit" disabled={isSaving || !name.trim()}>
              {isSaving
                ? intl.formatMessage({
                    id: 'admin.settings.channels.tagList.saving',
                    defaultMessage: 'Saving…',
                  })
                : isEdit
                  ? intl.formatMessage({
                      id: 'admin.settings.channels.tagList.save',
                      defaultMessage: 'Save changes',
                    })
                  : intl.formatMessage({
                      id: 'admin.settings.channels.tagList.create',
                      defaultMessage: 'Create tag',
                    })}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

function VisibilityCard({
  value,
  label,
  description,
  icon,
}: {
  value: string
  label: string
  description: string
  icon: ReactNode
}) {
  return (
    <Radio.Root
      value={value}
      aria-label={label}
      className={cn(
        'group flex flex-col items-stretch gap-1 rounded-lg border px-3 py-2.5 text-start transition-colors outline-none',
        'border-border bg-muted/30 hover:bg-muted/60 cursor-pointer',
        'focus-visible:ring-2 focus-visible:ring-ring/50',
        'data-checked:border-primary data-checked:bg-primary/10'
      )}
    >
      <div className="flex items-center gap-2">
        <span className="text-muted-foreground group-data-checked:text-primary">{icon}</span>
        <span className="text-sm font-semibold group-data-checked:text-primary">{label}</span>
      </div>
      <span className="text-xs text-muted-foreground leading-snug">{description}</span>
    </Radio.Root>
  )
}

// ============================================================================
// PostTag List (main export)
// ============================================================================

interface TagsSettingsPageProps {
  initialTags: PostTag[]
  boards: Board[]
}

export function TagsSettingsPage({ initialTags, boards }: TagsSettingsPageProps) {
  const intl = useIntl()
  const router = useRouter()
  const [, startTransition] = useTransition()
  const [tags, setTags] = useState(initialTags)
  const [dialogOpen, setDialogOpen] = useState(false)
  const [editingTag, setEditingTag] = useState<PostTag | null>(null)
  const [deletingTag, setDeletingTag] = useState<PostTag | null>(null)

  // Colour changes save on change; a failure reverts the dot and the autosave
  // handler shows the one toast.
  const colorMutation = useMutation({
    mutationFn: (input: { id: string; color: string; previousColor: string }) =>
      updatePostTagFn({ data: { id: input.id, color: input.color } }),
    meta: AUTOSAVE,
    onSuccess: () => startTransition(() => router.invalidate()),
    onError: (_error, input) =>
      setTags((prev) =>
        prev.map((t) => (t.id === input.id ? { ...t, color: input.previousColor } : t))
      ),
  })

  function handleColorChange(tag: PostTag, color: string) {
    setTags((prev) => prev.map((t) => (t.id === tag.id ? { ...t, color } : t)))
    colorMutation.mutate({ id: tag.id, color, previousColor: tag.color })
  }

  function handleTagSaved(saved: PostTag) {
    if (editingTag) {
      setTags((prev) => prev.map((t) => (t.id === saved.id ? saved : t)))
    } else {
      setTags((prev) => [...prev, saved])
    }
    startTransition(() => router.invalidate())
  }

  function openCreate() {
    setEditingTag(null)
    setDialogOpen(true)
  }

  function openEdit(tag: PostTag) {
    setEditingTag(tag)
    setDialogOpen(true)
  }

  async function handleDelete() {
    if (!deletingTag) return
    try {
      await deletePostTagFn({ data: { id: deletingTag.id } })
      setTags((prev) => prev.filter((t) => t.id !== deletingTag.id))
      startTransition(() => router.invalidate())
    } catch (error) {
      toastError(
        error,
        intl.formatMessage({
          id: 'admin.settings.channels.tagList.deleteFailed',
          defaultMessage: 'Failed to delete tag',
        })
      )
    } finally {
      setDeletingTag(null)
    }
  }

  const newTag = (
    <NewButton noun="tag" onClick={openCreate}>
      <FormattedMessage id="admin.settings.channels.tagList.newTag" defaultMessage="New tag" />
    </NewButton>
  )

  return (
    <SettingsPage page="/admin/settings/tags" actions={tags.length > 0 ? newTag : undefined}>
      <SettingsCard flush>
        {tags.length === 0 ? (
          <EmptyState
            size="compact"
            icon={TagIcon}
            title={intl.formatMessage({
              id: 'admin.settings.channels.tagList.emptyTitle',
              defaultMessage: 'No tags yet',
            })}
            description={intl.formatMessage({
              id: 'admin.settings.channels.tagList.emptyDescription',
              defaultMessage: 'Tags label posts for filtering.',
            })}
            action={newTag}
          />
        ) : (
          <SettingsList>
            {tags.map((tag) => (
              <SettingsListRow
                key={tag.id}
                leading={
                  <ColorPickerPopover
                    color={tag.color}
                    onColorChange={(c) => handleColorChange(tag, c)}
                    trigger={
                      <button
                        type="button"
                        aria-label={intl.formatMessage(
                          {
                            id: 'admin.settings.channels.tagList.changeColour',
                            defaultMessage: 'Change colour of {name}',
                          },
                          { name: tag.name }
                        )}
                        className="flex cursor-pointer rounded-full hover:ring-2 hover:ring-muted-foreground/40 hover:ring-offset-1"
                      >
                        <RowDot color={tag.color} />
                      </button>
                    }
                  />
                }
                title={tag.name}
                badges={
                  !tag.isPublic ? (
                    <Badge size="sm" variant="secondary">
                      <FormattedMessage
                        id="admin.settings.channels.tagList.internal"
                        defaultMessage="Internal"
                      />
                    </Badge>
                  ) : undefined
                }
                meta={tag.description || undefined}
                actions={[
                  {
                    label: intl.formatMessage({
                      id: 'admin.settings.channels.tagList.edit',
                      defaultMessage: 'Edit',
                    }),
                    onSelect: () => openEdit(tag),
                  },
                  {
                    label: intl.formatMessage({
                      id: 'admin.settings.channels.tagList.delete',
                      defaultMessage: 'Delete',
                    }),
                    onSelect: () => setDeletingTag(tag),
                    destructive: true,
                  },
                ]}
              />
            ))}
          </SettingsList>
        )}
      </SettingsCard>

      <AiBackfillCard tags={tags} boards={boards} />

      {/* Create/Edit dialog */}
      <TagDialog
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        tag={editingTag}
        onSaved={handleTagSaved}
      />

      {/* Delete confirmation */}
      <ConfirmDialog
        open={!!deletingTag}
        onOpenChange={() => setDeletingTag(null)}
        title={intl.formatMessage({
          id: 'admin.settings.channels.tagList.deleteTitle',
          defaultMessage: 'Delete tag?',
        })}
        description={intl.formatMessage(
          {
            id: 'admin.settings.channels.tagList.deleteDescription',
            defaultMessage: '"{name}" will be removed from all posts. This cannot be undone.',
          },
          { name: deletingTag?.name ?? '' }
        )}
        confirmLabel={intl.formatMessage({
          id: 'admin.settings.channels.tagList.deleteConfirm',
          defaultMessage: 'Delete tag',
        })}
        variant="destructive"
        onConfirm={handleDelete}
      />
    </SettingsPage>
  )
}
