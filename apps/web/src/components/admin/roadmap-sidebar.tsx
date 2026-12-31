import { FormattedMessage, useIntl } from 'react-intl'
import { useState } from 'react'
import {
  MapIcon,
  EllipsisVerticalIcon,
  PencilIcon,
  TrashIcon,
  ArrowPathIcon,
  LockClosedIcon,
} from '@heroicons/react/24/solid'
import { Button } from '@/components/ui/button'
import { ScrollArea } from '@/components/ui/scroll-area'
import { PaneAddButton } from '@/components/shared/pane-add-button'
import { PageHeader } from '@/components/shared/page-header'
import { FilterSection } from '@/components/shared/filter-section'
import { MENU_ICON, MENU_ROW } from '@/components/ui/menu'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { ConfirmDialog } from '@/components/shared/confirm-dialog'
import { cn } from '@/lib/shared/utils'
import { useRoadmaps } from '@/lib/client/hooks/use-roadmaps-query'
import { useCreateRoadmap, useUpdateRoadmap, useDeleteRoadmap } from '@/lib/client/mutations'
import type { RoadmapView } from '@/lib/client/hooks/use-roadmaps-query'
import { roadmapToSelect } from '@/lib/shared/roadmap-config'
import {
  useAdminBoards,
  useAdminStatuses,
  useAdminTags,
} from '@/lib/client/hooks/use-admin-catalogues'
import { useAdminSegments } from '@/lib/client/hooks/use-segments-queries'
import { RoadmapBuilderForm, type RoadmapBuilderValue } from './roadmap-builder-form'
import { toastError } from '@/lib/client/error-notice'
import { OwnDirection } from '@/components/ui/own-direction'

interface RoadmapSidebarProps {
  selectedRoadmapId: string | null
  onSelectRoadmap: (roadmapId: string | null) => void
  /** The create dialog, when the page also opens it (from its empty state). */
  createOpen?: boolean
  onCreateOpenChange?: (open: boolean) => void
}

export function RoadmapSidebar({
  selectedRoadmapId,
  onSelectRoadmap,
  createOpen,
  onCreateOpenChange,
}: RoadmapSidebarProps) {
  const intl = useIntl()
  const [ownCreateOpen, setOwnCreateOpen] = useState(false)
  const isCreateDialogOpen = createOpen ?? ownCreateOpen
  const setIsCreateDialogOpen = onCreateOpenChange ?? setOwnCreateOpen
  const [isEditDialogOpen, setIsEditDialogOpen] = useState(false)
  const [isDeleteDialogOpen, setIsDeleteDialogOpen] = useState(false)
  const [editingRoadmap, setEditingRoadmap] = useState<RoadmapView | null>(null)
  const [deletingRoadmap, setDeletingRoadmap] = useState<RoadmapView | null>(null)

  const { data: roadmaps, isLoading } = useRoadmaps()
  const { data: statuses = [] } = useAdminStatuses()
  const { data: boards = [] } = useAdminBoards()
  const { data: tags = [] } = useAdminTags()
  const { data: segments = [] } = useAdminSegments()
  const createRoadmap = useCreateRoadmap()
  const updateRoadmap = useUpdateRoadmap()
  const deleteRoadmap = useDeleteRoadmap()

  const handleCreateSubmit = async (value: RoadmapBuilderValue) => {
    try {
      // Loaded on demand: slugify carries large transliteration tables that
      // the roadmap page otherwise never needs.
      const { slugify } = await import('@/lib/shared/utils/slugify')
      const newRoadmap = await createRoadmap.mutateAsync({
        ...value,
        slug: slugify(value.name),
      })
      setIsCreateDialogOpen(false)
      onSelectRoadmap(newRoadmap.id)
    } catch (error) {
      toastError(
        error,
        intl.formatMessage({
          id: 'admin.roadmap.sidebar.createFailed',
          defaultMessage: "Couldn't create roadmap. Try again.",
        })
      )
    }
  }

  const handleEditSubmit = async (value: RoadmapBuilderValue) => {
    if (!editingRoadmap) return

    try {
      await updateRoadmap.mutateAsync({
        roadmapId: editingRoadmap.id,
        input: value,
      })
      setIsEditDialogOpen(false)
      setEditingRoadmap(null)
    } catch (error) {
      toastError(
        error,
        intl.formatMessage({
          id: 'admin.roadmap.sidebar.updateFailed',
          defaultMessage: "Couldn't update roadmap. Try again.",
        })
      )
    }
  }

  const handleDelete = async () => {
    if (!deletingRoadmap) return

    try {
      await deleteRoadmap.mutateAsync(deletingRoadmap.id)
      setIsDeleteDialogOpen(false)
      setDeletingRoadmap(null)
      if (selectedRoadmapId === deletingRoadmap.id) {
        onSelectRoadmap(
          roadmapToSelect(roadmaps ?? [], null, { excluding: deletingRoadmap.id })?.id ?? null
        )
      }
    } catch (error) {
      toastError(
        error,
        intl.formatMessage({
          id: 'admin.roadmap.sidebar.deleteFailed',
          defaultMessage: "Couldn't delete roadmap. Try again.",
        })
      )
    }
  }

  const openEditDialog = (roadmap: RoadmapView) => {
    setEditingRoadmap(roadmap)
    setIsEditDialogOpen(true)
  }

  const openDeleteDialog = (roadmap: RoadmapView) => {
    setDeletingRoadmap(roadmap)
    setIsDeleteDialogOpen(true)
  }

  return (
    <aside
      data-side-pane=""
      className="w-64 xl:w-72 shrink-0 flex flex-col border-e border-chrome-hairline bg-background overflow-hidden"
    >
      <div className="shrink-0 px-5 py-3.5">
        <PageHeader
          as="h2"
          title={intl.formatMessage({
            id: 'admin.roadmap.sidebar.roadmap',
            defaultMessage: 'Roadmap',
          })}
        />
      </div>

      {/* Selector + list — the "Roadmaps" subheading routes through the shared
          FilterSection (static label + create button in the action slot) so it
          matches every other admin left pane. */}
      <ScrollArea className="flex-1">
        <div className="px-2.5 pb-5">
          <FilterSection
            title={intl.formatMessage({
              id: 'admin.roadmap.sidebar.roadmaps',
              defaultMessage: 'Roadmaps',
            })}
            action={
              <PaneAddButton
                label={intl.formatMessage({
                  id: 'admin.roadmap.sidebar.newRoadmap',
                  defaultMessage: 'New roadmap',
                })}
                onClick={() => setIsCreateDialogOpen(true)}
              />
            }
          >
            {isLoading ? (
              <div className="flex items-center justify-center py-8">
                <ArrowPathIcon className="h-5 w-5 animate-spin text-muted-foreground" />
              </div>
            ) : roadmaps?.length === 0 ? null : (
              <div className="space-y-1">
                {roadmaps?.map((roadmap) => (
                  <div
                    key={roadmap.id}
                    data-active={selectedRoadmapId === roadmap.id || undefined}
                    className={cn(
                      MENU_ROW,
                      'group w-full cursor-pointer',
                      selectedRoadmapId === roadmap.id
                        ? 'bg-muted text-foreground font-medium'
                        : 'text-muted-foreground hover:text-foreground hover:bg-muted/50'
                    )}
                    onClick={() => onSelectRoadmap(roadmap.id)}
                  >
                    <MapIcon
                      className={cn(
                        MENU_ICON,
                        selectedRoadmapId === roadmap.id ? 'text-primary' : ''
                      )}
                    />
                    <span className="min-w-0 flex-1 truncate">
                      <OwnDirection>{roadmap.name}</OwnDirection>
                    </span>
                    {roadmap.visibility !== 'public' && (
                      <LockClosedIcon className="h-3 w-3 text-muted-foreground/60 shrink-0" />
                    )}
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button
                          variant="ghost"
                          size="icon"
                          className="size-5 opacity-0 group-hover:opacity-100 -me-1"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <EllipsisVerticalIcon className="h-4 w-4" />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        <DropdownMenuItem onClick={() => openEditDialog(roadmap)}>
                          <PencilIcon className="h-4 w-4 me-2" />
                          <FormattedMessage id="admin.roadmap.sidebar.edit" defaultMessage="Edit" />
                        </DropdownMenuItem>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem
                          className="text-destructive focus:text-destructive"
                          onClick={() => openDeleteDialog(roadmap)}
                        >
                          <TrashIcon className="h-4 w-4 me-2" />
                          <FormattedMessage
                            id="admin.roadmap.sidebar.delete"
                            defaultMessage="Delete"
                          />
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </div>
                ))}
              </div>
            )}
          </FilterSection>
        </div>
      </ScrollArea>

      {/* Create Dialog */}
      <Dialog open={isCreateDialogOpen} onOpenChange={setIsCreateDialogOpen}>
        <DialogContent className="sm:max-w-3xl">
          <DialogHeader>
            <DialogTitle>
              <FormattedMessage
                id="admin.roadmap.sidebar.createRoadmap"
                defaultMessage="Create roadmap"
              />
            </DialogTitle>
            <DialogDescription>
              <FormattedMessage
                id="admin.roadmap.sidebar.defineASavedView"
                defaultMessage="Define a saved view over posts using statuses or ETA periods."
              />
            </DialogDescription>
          </DialogHeader>
          <RoadmapBuilderForm
            statuses={statuses}
            boards={boards}
            tags={tags}
            segments={segments}
            isPending={createRoadmap.isPending}
            submitLabel={intl.formatMessage({
              id: 'admin.roadmap.sidebar.createRoadmap',
              defaultMessage: 'Create roadmap',
            })}
            onCancel={() => setIsCreateDialogOpen(false)}
            onSubmit={handleCreateSubmit}
          />
        </DialogContent>
      </Dialog>

      {/* Edit Dialog */}
      <Dialog open={isEditDialogOpen} onOpenChange={setIsEditDialogOpen}>
        <DialogContent className="sm:max-w-3xl">
          <DialogHeader>
            <DialogTitle>
              <FormattedMessage
                id="admin.roadmap.sidebar.editRoadmap"
                defaultMessage="Edit roadmap"
              />
            </DialogTitle>
            <DialogDescription>
              <FormattedMessage
                id="admin.roadmap.sidebar.updateYourRoadmapSettings"
                defaultMessage="Update your roadmap settings."
              />
            </DialogDescription>
          </DialogHeader>
          {editingRoadmap && (
            <RoadmapBuilderForm
              key={editingRoadmap.id}
              roadmap={editingRoadmap}
              statuses={statuses}
              boards={boards}
              tags={tags}
              segments={segments}
              isPending={updateRoadmap.isPending}
              submitLabel={intl.formatMessage({
                id: 'admin.roadmap.sidebar.saveChanges',
                defaultMessage: 'Save changes',
              })}
              onCancel={() => setIsEditDialogOpen(false)}
              onSubmit={handleEditSubmit}
            />
          )}
        </DialogContent>
      </Dialog>

      {/* Delete Confirmation */}
      <ConfirmDialog
        open={isDeleteDialogOpen}
        onOpenChange={setIsDeleteDialogOpen}
        title={intl.formatMessage({
          id: 'admin.roadmap.sidebar.deleteRoadmap',
          defaultMessage: 'Delete roadmap?',
        })}
        description={intl.formatMessage(
          {
            id: 'admin.roadmap.sidebar.deleteDescription',
            defaultMessage:
              'Are you sure you want to delete "{name}"? Posts are not changed because roadmap placement is derived from their fields.',
          },
          {
            name: deletingRoadmap?.name ?? '',
          }
        )}
        confirmLabel={intl.formatMessage({
          id: 'admin.roadmap.sidebar.deleteRoadmapConfirm',
          defaultMessage: 'Delete roadmap',
        })}
        variant="destructive"
        isPending={deleteRoadmap.isPending}
        onConfirm={handleDelete}
      />
    </aside>
  )
}
