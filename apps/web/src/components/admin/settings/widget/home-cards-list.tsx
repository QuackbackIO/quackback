import { FormattedMessage, useIntl, type IntlShape, type MessageDescriptor } from 'react-intl'
import { useId, useState, type ReactNode } from 'react'
import { Bars3Icon, PlusIcon } from '@heroicons/react/24/solid'
import {
  DndContext,
  closestCenter,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core'
import {
  arrayMove,
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { SettingsList, SettingsListRow } from '@/components/admin/settings/settings-list'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { StateBadge } from '@/components/shared/state-badge'
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { isWidgetCardLink } from '@/lib/shared/widget/card-link'
import { cn } from '@/lib/shared/utils'
import type {
  WidgetCardAudience,
  WidgetHomeCard,
  WidgetHomeCardType,
} from '@/lib/shared/types/settings'

export const MAX_HOME_CARDS = 8

const invalidLink = {
  id: 'admin.settings.widget.homeCardsList.urlInvalid',
  defaultMessage: 'Enter a full http:// or https:// URL.',
}
const addLink = {
  id: 'admin.settings.widget.homeCardsList.addLinkCard',
  defaultMessage: 'Add link card',
}
function needsRepair(card: WidgetHomeCard) {
  return (card.type === 'link' || card.url !== undefined) && !isWidgetCardLink(card.url ?? '')
}

const CARD_TYPE_LABEL: Record<WidgetHomeCardType, MessageDescriptor> = {
  feedback: { id: 'admin.settings.widget.homeCardsList.typeFeedback', defaultMessage: 'Feedback' },
  new_conversation: {
    id: 'admin.settings.widget.homeCardsList.typeNewConversation',
    defaultMessage: 'New conversation',
  },
  article_search: {
    id: 'admin.settings.widget.homeCardsList.typeArticleSearch',
    defaultMessage: 'Article search',
  },
  latest_updates: {
    id: 'admin.settings.widget.homeCardsList.typeLatestUpdates',
    defaultMessage: 'Latest updates',
  },
  link: { id: 'admin.settings.widget.homeCardsList.typeLink', defaultMessage: 'Link' },
}

const AUDIENCE_LABEL: Record<WidgetCardAudience, MessageDescriptor> = {
  everyone: {
    id: 'admin.settings.widget.homeCardsList.audienceEveryone',
    defaultMessage: 'Show to everyone',
  },
  anonymous: {
    id: 'admin.settings.widget.homeCardsList.audienceAnonymous',
    defaultMessage: 'Signed-out visitors only',
  },
  identified: {
    id: 'admin.settings.widget.homeCardsList.audienceIdentified',
    defaultMessage: 'Signed-in users only',
  },
}

/** A card kind's name, or the stored kind when the page does not know it. */
function typeLabel(intl: IntlShape, type: WidgetHomeCardType): string {
  const label = CARD_TYPE_LABEL[type]
  return label ? intl.formatMessage(label) : type
}

function rowTitle(intl: IntlShape, card: WidgetHomeCard): string {
  return card.title || typeLabel(intl, card.type)
}

/** The muted second line: the card kind when it has a custom title, and a non-default audience. */
function rowMeta(intl: IntlShape, card: WidgetHomeCard): string | undefined {
  const parts: string[] = []
  if (card.title) parts.push(typeLabel(intl, card.type))
  if (card.audience && card.audience !== 'everyone')
    parts.push(intl.formatMessage(AUDIENCE_LABEL[card.audience]))
  return parts.length ? parts.join(' · ') : undefined
}

interface HomeCardsListProps {
  cards: WidgetHomeCard[]
  /** Receives the full replacement array (order matters). */
  onChange: (next: WidgetHomeCard[]) => void
  disabled?: boolean
}

/**
 * The widget Home cards as compact, draggable rows. A row's menu opens the
 * editor in a dialog; every card field stays editable there.
 */
export function HomeCardsList({ cards, onChange, disabled = false }: HomeCardsListProps) {
  const intl = useIntl()
  const dndId = useId()
  const [draft, setDraft] = useState<WidgetHomeCard | null>(null)
  const [editingId, setEditingId] = useState<string | null>(null)
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates })
  )
  const editing = draft ?? cards.find((c) => c.id === editingId)

  if (cards.some(needsRepair)) {
    return <RepairLinks cards={cards} disabled={disabled} onChange={onChange} />
  }

  function closeEditor() {
    setEditingId(null)
    setDraft(null)
  }

  function handleDragEnd(event: DragEndEvent) {
    const { active, over } = event
    if (!over || active.id === over.id) return
    const from = cards.findIndex((c) => c.id === active.id)
    const to = cards.findIndex((c) => c.id === over.id)
    if (from < 0 || to < 0) return
    onChange(arrayMove(cards, from, to))
  }

  function updateCard(id: string, patch: Partial<WidgetHomeCard>) {
    onChange(cards.map((c) => (c.id === id ? { ...c, ...patch } : c)))
  }

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between">
        <Label className="text-sm font-medium">
          <FormattedMessage
            id="admin.settings.widget.homeCardsList.homeCards"
            defaultMessage="Home cards"
          />
        </Label>
        <Button
          variant="outline"
          size="sm"
          disabled={disabled || cards.length >= MAX_HOME_CARDS}
          onClick={() => setDraft({ id: crypto.randomUUID(), type: 'link' })}
        >
          <PlusIcon className="size-3.5 me-1.5" />
          <FormattedMessage {...addLink} />
        </Button>
      </div>

      <div className="overflow-hidden rounded-lg border border-border/50">
        <DndContext
          id={dndId}
          sensors={sensors}
          collisionDetection={closestCenter}
          onDragEnd={handleDragEnd}
        >
          <SortableContext items={cards.map((c) => c.id)} strategy={verticalListSortingStrategy}>
            <SettingsList>
              {cards.map((card) => (
                <SortableCardRow key={card.id} id={card.id}>
                  {(grip) => (
                    <SettingsListRow
                      grip={grip}
                      title={rowTitle(intl, card)}
                      meta={rowMeta(intl, card)}
                      badges={card.enabled === false ? <StateBadge state="off" /> : undefined}
                      actionsLabel={rowTitle(intl, card)}
                      actions={[
                        {
                          label: intl.formatMessage({
                            id: 'admin.settings.widget.homeCardsList.edit',
                            defaultMessage: 'Edit',
                          }),
                          onSelect: () => setEditingId(card.id),
                        },
                        ...(card.type === 'link'
                          ? []
                          : [
                              {
                                label:
                                  card.enabled === false
                                    ? intl.formatMessage({
                                        id: 'admin.settings.widget.homeCardsList.show',
                                        defaultMessage: 'Show',
                                      })
                                    : intl.formatMessage({
                                        id: 'admin.settings.widget.homeCardsList.hide',
                                        defaultMessage: 'Hide',
                                      }),
                                disabled,
                                onSelect: () =>
                                  updateCard(card.id, { enabled: card.enabled === false }),
                              },
                            ]),
                        ...(card.type === 'link'
                          ? [
                              {
                                label: intl.formatMessage({
                                  id: 'admin.settings.widget.homeCardsList.remove',
                                  defaultMessage: 'Remove',
                                }),
                                destructive: true,
                                disabled,
                                onSelect: () => onChange(cards.filter((c) => c.id !== card.id)),
                              },
                            ]
                          : []),
                      ]}
                    />
                  )}
                </SortableCardRow>
              ))}
            </SettingsList>
          </SortableContext>
        </DndContext>
      </div>

      <p className="text-[13px] text-muted-foreground">
        <FormattedMessage
          id="admin.settings.widget.homeCardsList.dragToReorderBuilt"
          defaultMessage="Drag to reorder. Built-in cards hide when their section is off."
        />
      </p>

      {editing && (
        <EditCardDialog
          key={editing.id}
          card={editing}
          adding={!!draft}
          disabled={disabled || (!!draft && cards.length >= MAX_HOME_CARDS)}
          onClose={closeEditor}
          onSave={(patch) => {
            if (draft) onChange([...cards, { ...draft, ...patch }])
            else updateCard(editing.id, patch)
            closeEditor()
          }}
        />
      )}
    </div>
  )
}

// The server validates the whole ordered list on every change. Let an
// operator fix multiple old addresses in one save, keeping every other card.
function RepairLinks({ cards, onChange, disabled }: HomeCardsListProps) {
  const intl = useIntl()
  const [replacements, setReplacements] = useState<Map<WidgetHomeCard, string>>(new Map())
  const [removed, setRemoved] = useState<Set<WidgetHomeCard>>(new Set())
  const invalid = cards.filter(needsRepair)
  const urlFor = (card: WidgetHomeCard) => replacements.get(card) ?? ''
  const ready = invalid.every((card) => removed.has(card) || isWidgetCardLink(urlFor(card).trim()))

  function save() {
    if (!ready || disabled) return
    const next = cards.flatMap((card) => {
      if (!needsRepair(card)) return [card]
      if (removed.has(card)) return card.type === 'link' ? [] : [{ ...card, url: undefined }]
      return [{ ...card, url: urlFor(card).trim() }]
    })
    onChange(next)
  }

  return (
    <fieldset disabled={disabled} className="space-y-3">
      <legend className="text-sm font-medium">
        <FormattedMessage
          id="admin.settings.widget.homeCardsList.homeCards"
          defaultMessage="Home cards"
        />
      </legend>
      <p role="alert" className="text-sm text-destructive">
        <FormattedMessage {...invalidLink} />
      </p>
      {invalid.map((card, index) => (
        <div key={index + card.id} className="flex items-end gap-2">
          <label className="min-w-0 flex-1 space-y-1 text-sm">
            <span className="block truncate">
              {index + 1}. {rowTitle(intl, card)}
            </span>
            <Input
              value={urlFor(card)}
              disabled={removed.has(card)}
              onChange={(event) =>
                setReplacements(new Map(replacements).set(card, event.target.value))
              }
              placeholder="https://example.com"
              maxLength={2000}
              aria-invalid={!removed.has(card) && !isWidgetCardLink(urlFor(card).trim())}
            />
          </label>
          <label className="flex h-9 items-center gap-1 text-sm">
            <input
              type="checkbox"
              checked={removed.has(card)}
              onChange={(event) => {
                const next = new Set(removed)
                if (event.target.checked) next.add(card)
                else next.delete(card)
                setRemoved(next)
              }}
            />
            <FormattedMessage
              id="admin.settings.widget.homeCardsList.remove"
              defaultMessage="Remove"
            />
            <span className="sr-only">
              {' '}
              {index + 1}. {rowTitle(intl, card)}
            </span>
          </label>
        </div>
      ))}
      <Button type="button" disabled={disabled || !ready} onClick={save}>
        <FormattedMessage
          id="admin.settings.widget.homeCardsList.saveChanges"
          defaultMessage="Save changes"
        />
      </Button>
    </fieldset>
  )
}

function EditCardDialog({
  card,
  adding,
  disabled,
  onClose,
  onSave,
}: {
  card: WidgetHomeCard
  adding: boolean
  disabled: boolean
  onClose: () => void
  onSave: (patch: Partial<WidgetHomeCard>) => void
}) {
  const intl = useIntl()
  const [title, setTitle] = useState(card.title ?? '')
  const [subtitle, setSubtitle] = useState(card.subtitle ?? '')
  const [url, setUrl] = useState(card.url ?? '')
  const [audience, setAudience] = useState<WidgetCardAudience>(card.audience ?? 'everyone')
  const isLink = card.type === 'link'
  const errorId = useId()
  const invalid = isLink && !isWidgetCardLink(url.trim())
  const showError = invalid && url.length > 0

  function submit(e: React.FormEvent) {
    e.preventDefault()
    if (disabled || invalid) return
    const patch: Partial<WidgetHomeCard> = {
      title: title.trim() || undefined,
      subtitle: subtitle.trim() || undefined,
      audience: audience === 'everyone' ? undefined : audience,
    }
    if (isLink) patch.url = url.trim()
    onSave(patch)
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>
            {adding ? (
              <FormattedMessage {...addLink} />
            ) : (
              <FormattedMessage
                id="admin.settings.widget.homeCardsList.editTitle"
                defaultMessage="{type, select, feedback {Edit feedback card} new_conversation {Edit new conversation card} article_search {Edit article search card} latest_updates {Edit latest updates card} other {Edit link card}}"
                values={{ type: card.type }}
              />
            )}
          </DialogTitle>
        </DialogHeader>
        <form onSubmit={submit} className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="home-card-title">
              <FormattedMessage
                id="admin.settings.widget.homeCardsList.title"
                defaultMessage="Title"
              />
            </Label>
            <Input
              id="home-card-title"
              value={title}
              maxLength={80}
              placeholder={intl.formatMessage({
                id: 'admin.settings.widget.homeCardsList.default',
                defaultMessage: 'Default',
              })}
              onChange={(e) => setTitle(e.target.value)}
              disabled={disabled}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="home-card-subtitle">
              <FormattedMessage
                id="admin.settings.widget.homeCardsList.subtitle"
                defaultMessage="Subtitle"
              />
            </Label>
            <Input
              id="home-card-subtitle"
              value={subtitle}
              maxLength={160}
              placeholder={intl.formatMessage({
                id: 'admin.settings.widget.homeCardsList.default',
                defaultMessage: 'Default',
              })}
              onChange={(e) => setSubtitle(e.target.value)}
              disabled={disabled}
            />
          </div>
          {isLink && (
            <div className="space-y-2">
              <Label htmlFor="home-card-url">
                <FormattedMessage
                  id="admin.settings.widget.homeCardsList.url"
                  defaultMessage="URL"
                />
              </Label>
              <Input
                id="home-card-url"
                aria-invalid={showError}
                aria-describedby={showError ? errorId : undefined}
                required
                value={url}
                maxLength={2000}
                placeholder="https://example.com"
                onChange={(e) => setUrl(e.target.value)}
                disabled={disabled}
              />
              {showError && (
                <p id={errorId} className="text-sm text-destructive" role="alert">
                  <FormattedMessage {...invalidLink} />
                </p>
              )}
            </div>
          )}
          <div className="space-y-2">
            <Label htmlFor="home-card-audience">
              <FormattedMessage
                id="admin.settings.widget.homeCardsList.audience"
                defaultMessage="Audience"
              />
            </Label>
            <Select
              value={audience}
              onValueChange={(val: WidgetCardAudience) => setAudience(val)}
              disabled={disabled}
            >
              <SelectTrigger id="home-card-audience" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {(Object.keys(AUDIENCE_LABEL) as WidgetCardAudience[]).map((value) => (
                  <SelectItem key={value} value={value}>
                    {intl.formatMessage(AUDIENCE_LABEL[value])}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              <FormattedMessage
                id="admin.settings.widget.homeCardsList.cancel"
                defaultMessage="Cancel"
              />
            </Button>
            <Button type="submit" disabled={disabled || invalid}>
              <FormattedMessage
                id="admin.settings.widget.homeCardsList.saveChanges"
                defaultMessage="Save changes"
              />
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

/** One sortable row; the render prop hands in the drag grip (keyboard reorder works through it). */
function SortableCardRow({
  id,
  children,
}: {
  id: string
  children: (grip: ReactNode) => ReactNode
}) {
  const intl = useIntl()
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id,
  })
  const grip = (
    <button
      type="button"
      className="cursor-grab touch-none text-muted-foreground/70 active:cursor-grabbing"
      aria-label={intl.formatMessage({
        id: 'admin.settings.widget.homeCardsList.reorderCard',
        defaultMessage: 'Reorder card',
      })}
      {...attributes}
      {...listeners}
    >
      <Bars3Icon className="size-4" />
    </button>
  )
  return (
    <div
      ref={setNodeRef}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      className={cn(isDragging && 'relative z-10 opacity-60')}
    >
      {children(grip)}
    </div>
  )
}
