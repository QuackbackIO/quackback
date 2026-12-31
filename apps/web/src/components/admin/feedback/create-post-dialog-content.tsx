import { errorText } from '@/lib/client/error-text'
import { FormattedMessage, useIntl } from 'react-intl'
import { useState, useCallback, useRef, lazy, Suspense } from 'react'
import { useKeyboardSubmit } from '@/lib/client/hooks/use-keyboard-submit'
import { ModalFooter } from '@/components/shared/modal-footer'
import { useForm, Controller } from 'react-hook-form'
import { standardSchemaResolver } from '@hookform/resolvers/standard-schema'
import { createPostSchema } from '@/lib/shared/schemas/posts'
import { useCreatePost } from '@/lib/client/mutations/posts'
import type { CreatePostInput } from '@/lib/shared/types'
import { useSimilarPosts } from '@/lib/client/hooks/use-similar-posts'
import { usePostMediaUpload } from '@/lib/client/hooks/use-image-upload'
import { DialogContent, DialogTitle } from '@/components/ui/dialog'
import { FolderIcon, TagIcon, UserIcon } from '@heroicons/react/24/outline'
import {
  LazyRichTextEditor,
  AttachFilesButton,
  AttachFilesField,
  LazyAgentOwnerAttachmentsField,
  useAttachFiles,
} from '@/components/ui/lazy-rich-text-editor'
import { Skeleton } from '@/components/ui/skeleton'
// Defer framer-motion via the public similar-posts-card lazy boundary so the
// admin/feedback bundle no longer pulls framer-motion into the SSR bundle.
const SimilarPostsCard = lazy(() =>
  import('@/components/public/similar-posts-card').then((m) => ({ default: m.SimilarPostsCard }))
)
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Badge } from '@/components/ui/badge'
import { FormControl, FormField, FormItem, FormMessage } from '@/components/ui/form'
import { FormError } from '@/components/shared/form-error'
import { TitleInput } from '@/components/shared/title-input'
import { AuthorSelector, type NewAuthor } from '@/components/shared/author-selector'
import { useCreatePortalUser, useUpdatePortalUser } from '@/lib/client/mutations'
import { cn } from '@/lib/shared/utils'
import type { JSONContent } from '@tiptap/react'
import type { EditorDocument } from '@/components/ui/rich-text-editor'
import type { Board, PostTag, PostStatusEntity } from '@/lib/shared/db-types'
import type { CurrentUser } from '@/lib/shared/types/inbox'
import { Form } from '@/components/ui/form'
import { attachmentRefusalCodeOf } from '@/lib/shared/files/attachment-refusal'

interface CreatePostDialogContentProps {
  boards: Board[]
  tags: PostTag[]
  statuses: PostStatusEntity[]
  currentUser: CurrentUser
  onPostCreated?: () => void
  open: boolean
  setOpen: (open: boolean) => void
}

/**
 * The create-post form inside its dialog. `CreatePostDialog` loads it on first
 * open, so the form library, selects and editor stay off the Feedback page's
 * first load, and mounts it afresh on each open, so every post starts empty.
 */
export function CreatePostDialogContent({
  boards,
  tags,
  statuses,
  currentUser,
  onPostCreated,
  open,
  setOpen,
}: CreatePostDialogContentProps) {
  const intl = useIntl()
  const defaultStatusId = statuses.find((s) => s.isDefault)?.id || statuses[0]?.id || ''
  const [contentJson, setContentJson] = useState<JSONContent | null>(null)

  const { upload: uploadMedia } = usePostMediaUpload()
  const [authorChoice, setAuthorChoice] = useState({ principalId: currentUser.principalId })
  const authorPrincipalId = authorChoice.principalId
  const chooseAuthor = (principalId: string, source: 'select' | 'create') => {
    // A pending creation keeps the callback from when it started. Even
    // reselecting the same author is a new choice that should win.
    setAuthorChoice((latest) =>
      source === 'create' && latest !== authorChoice ? latest : { principalId }
    )
  }
  const createPostMutation = useCreatePost()
  const createUserMutation = useCreatePortalUser()
  const updateUserMutation = useUpdatePortalUser()
  const handleCreateUser = async (data: { name: string; email?: string }): Promise<NewAuthor> => {
    const result = await createUserMutation.mutateAsync(data)
    return result
  }
  const handleEditUser = async (data: {
    principalId: string
    name: string
    email?: string
  }): Promise<NewAuthor> => {
    await updateUserMutation.mutateAsync({
      principalId: data.principalId,
      name: data.name,
      email: data.email || undefined,
    })
    return { principalId: data.principalId, name: data.name, email: data.email || null }
  }
  const userMutationPending = createUserMutation.isPending || updateUserMutation.isPending

  const form = useForm({
    resolver: standardSchemaResolver(createPostSchema),
    defaultValues: {
      title: '',
      content: '',
      boardId: boards[0]?.id || '',
      statusId: defaultStatusId,
      tagIds: [] as string[],
    },
  })

  const handleContentChange = useCallback(
    (document: EditorDocument) => {
      setContentJson(document.json())
      form.setValue('content', document.markdown(), { shouldValidate: false, shouldDirty: true })
    },
    [form]
  )

  const attach = useAttachFiles()
  const [mediaPending, setMediaPending] = useState(false)

  // The shortcut can submit again before the button reflects the pending save.
  const creating = useRef(false)
  const handleSubmit = form.handleSubmit((data) => {
    if (creating.current || attach.holdSubmit || mediaPending) return
    creating.current = true
    createPostMutation.mutate(
      {
        title: data.title,
        content: data.content,
        boardId: data.boardId,
        statusId: data.statusId,
        tagIds: data.tagIds,
        // No details written means no document: the post carries its title alone.
        ...(contentJson ? { contentJson } : {}),
        authorPrincipalId,
        ...(attach.attachments?.length ? { attachments: attach.attachments } : {}),
      } as CreatePostInput & { authorPrincipalId?: string },
      {
        onSuccess: () => {
          setOpen(false)
          onPostCreated?.()
        },
        onError: (err) => {
          creating.current = false
          attach.setRefusal(attachmentRefusalCodeOf(err))
        },
      }
    )
  })

  const handleKeyDown = useKeyboardSubmit(handleSubmit)

  const watchedTitle = form.watch('title')
  const watchedBoardId = form.watch('boardId')
  const watchedStatusId = form.watch('statusId')

  const { posts: similarPosts } = useSimilarPosts({
    title: watchedTitle,
    enabled: open && !!watchedBoardId,
  })

  const selectedBoard = boards.find((b) => b.id === watchedBoardId)
  const selectedStatus = statuses.find((s) => s.id === watchedStatusId)

  return (
    <DialogContent
      className="w-[95vw] max-w-5xl p-0 gap-0 overflow-hidden"
      onKeyDown={handleKeyDown}
    >
      <DialogTitle className="sr-only">
        <FormattedMessage
          id="admin.feedback.createPost.createNewPost"
          defaultMessage="Create new post"
        />
      </DialogTitle>

      <Form {...form}>
        <form onSubmit={handleSubmit}>
          <div className="flex min-h-[420px]">
            {/* Left column: Title + Content */}
            <div className="flex-1 min-w-0 flex flex-col">
              <div className="px-4 sm:px-6 py-4 space-y-2 flex-1">
                {createPostMutation.isError && !attach.refusal && (
                  <FormError
                    message={errorText(
                      createPostMutation.error,
                      intl.formatMessage({
                        id: 'admin.feedback.createPost.createFailed',
                        defaultMessage: "Couldn't create the post",
                      })
                    )}
                    className="px-3 py-2 mb-4"
                  />
                )}

                <TitleInput
                  control={form.control}
                  placeholder={intl.formatMessage({
                    id: 'admin.feedback.createPost.whatsTheFeedbackAbout',
                    defaultMessage: "What's the feedback about?",
                  })}
                  autoFocus
                />

                <FormField
                  control={form.control}
                  name="content"
                  render={() => (
                    <FormItem>
                      <FormControl>
                        <Suspense
                          fallback={
                            <Skeleton
                              className="w-full rounded-md"
                              style={{ minHeight: '200px' }}
                            />
                          }
                        >
                          <LazyRichTextEditor
                            parentHandlesModEnter
                            value={contentJson || ''}
                            onDocumentChange={handleContentChange}
                            placeholder={intl.formatMessage({
                              id: 'admin.feedback.createPost.addMoreDetailsType',
                              defaultMessage: 'Add more details… Type / for commands',
                            })}
                            minHeight="200px"
                            borderless
                            toolbarPosition="bottom"
                            features={{
                              headings: true,
                              codeBlocks: true,
                              taskLists: true,
                              blockquotes: true,
                              dividers: true,
                              images: true,
                              videos: true,
                              tables: true,
                              embeds: true,
                              quackbackEmbeds: true,
                              bubbleMenu: true,
                              slashMenu: true,
                            }}
                            onImageUpload={uploadMedia}
                            onVideoUpload={uploadMedia}
                            onMediaPendingChange={setMediaPending}
                          />
                        </Suspense>
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                <AttachFilesField control={attach} Field={LazyAgentOwnerAttachmentsField} />
                <AttachFilesButton control={attach} disabled={createPostMutation.isPending} />
              </div>

              {/* Similar posts card */}
              <div className="px-4 sm:px-6">
                <Suspense fallback={null}>
                  <SimilarPostsCard
                    posts={similarPosts}
                    show={watchedTitle.length >= 10}
                    className="pt-2"
                  />
                </Suspense>
              </div>
            </div>

            {/* Right sidebar: Metadata (lg+) */}
            <aside className="hidden lg:block w-64 shrink-0 border-s border-border/30 bg-muted/5">
              <div className="p-4 space-y-5">
                {/* Author */}
                <div className="space-y-1.5">
                  <div className="flex items-center gap-2 text-sm text-muted-foreground">
                    <UserIcon className="h-4 w-4" />
                    <span>
                      <FormattedMessage
                        id="admin.feedback.createPost.author"
                        defaultMessage="Author"
                      />
                    </span>
                  </div>
                  <AuthorSelector
                    value={authorPrincipalId}
                    onChange={chooseAuthor}
                    fallbackName={currentUser.name}
                    onCreateUser={handleCreateUser}
                    onEditUser={handleEditUser}
                    isCreating={userMutationPending}
                  />
                </div>

                {/* Board */}
                <div className="space-y-1.5">
                  <div className="flex items-center gap-2 text-sm text-muted-foreground">
                    <FolderIcon className="h-4 w-4" />
                    <span>
                      <FormattedMessage
                        id="admin.feedback.createPost.board"
                        defaultMessage="Board"
                      />
                    </span>
                  </div>
                  <FormField
                    control={form.control}
                    name="boardId"
                    render={({ field }) => (
                      <FormItem>
                        <Select onValueChange={field.onChange} value={field.value as string}>
                          <FormControl>
                            <SelectTrigger size="sm" className="w-full text-xs">
                              <SelectValue
                                placeholder={intl.formatMessage({
                                  id: 'admin.feedback.createPost.selectBoard',
                                  defaultMessage: 'Select board',
                                })}
                              >
                                {selectedBoard ? (
                                  <span dir="auto">{selectedBoard.name}</span>
                                ) : (
                                  intl.formatMessage({
                                    id: 'admin.feedback.createPost.selectBoard',
                                    defaultMessage: 'Select board',
                                  })
                                )}
                              </SelectValue>
                            </SelectTrigger>
                          </FormControl>
                          <SelectContent>
                            {boards.map((board) => (
                              <SelectItem key={board.id} value={board.id}>
                                <span dir="auto">{board.name}</span>
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                </div>

                {/* Status */}
                <div className="space-y-1.5">
                  <span className="text-sm text-muted-foreground">
                    <FormattedMessage
                      id="admin.feedback.createPost.status"
                      defaultMessage="Status"
                    />
                  </span>
                  <FormField
                    control={form.control}
                    name="statusId"
                    render={({ field }) => (
                      <FormItem>
                        <Select
                          onValueChange={field.onChange}
                          value={field.value as string | undefined}
                        >
                          <FormControl>
                            <SelectTrigger size="sm" className="w-full text-xs">
                              <SelectValue>
                                {selectedStatus && (
                                  <div className="flex items-center gap-1.5">
                                    <span
                                      className="h-2 w-2 rounded-full shrink-0"
                                      style={{ backgroundColor: selectedStatus.color }}
                                    />
                                    <span dir="auto">{selectedStatus.name}</span>
                                  </div>
                                )}
                              </SelectValue>
                            </SelectTrigger>
                          </FormControl>
                          <SelectContent>
                            {statuses.map((status) => (
                              <SelectItem key={status.id} value={status.id}>
                                <div className="flex items-center gap-1.5">
                                  <span
                                    className="h-2 w-2 rounded-full"
                                    style={{ backgroundColor: status.color }}
                                  />
                                  <span dir="auto">{status.name}</span>
                                </div>
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                </div>

                {/* Tags */}
                {tags.length > 0 && (
                  <div className="space-y-1.5">
                    <div className="flex items-center gap-2 text-sm text-muted-foreground">
                      <TagIcon className="h-4 w-4" />
                      <span>
                        <FormattedMessage
                          id="admin.feedback.createPost.tags"
                          defaultMessage="Tags"
                        />
                      </span>
                    </div>
                    <Controller
                      control={form.control}
                      name="tagIds"
                      render={({ field }) => {
                        const selectedIds = (field.value ?? []) as string[]
                        return (
                          <div className="flex flex-wrap gap-1">
                            {tags.map((tag) => {
                              const isSelected = selectedIds.includes(tag.id)
                              return (
                                <Badge
                                  key={tag.id}
                                  variant="secondary"
                                  className={cn(
                                    'cursor-pointer text-[11px] transition-colors',
                                    isSelected
                                      ? 'bg-foreground text-background hover:bg-foreground/90'
                                      : 'hover:bg-muted/80'
                                  )}
                                  onClick={() => {
                                    if (isSelected) {
                                      field.onChange(selectedIds.filter((id) => id !== tag.id))
                                    } else {
                                      field.onChange([...selectedIds, tag.id])
                                    }
                                  }}
                                >
                                  <span dir="auto">{tag.name}</span>
                                </Badge>
                              )
                            })}
                          </div>
                        )
                      }}
                    />
                  </div>
                )}
              </div>
            </aside>
          </div>

          {/* Inline metadata strip (below lg) */}
          <div className="lg:hidden border-t border-border/30 px-4 py-3">
            <div className="flex flex-wrap items-center gap-3">
              <AuthorSelector
                value={authorPrincipalId}
                onChange={chooseAuthor}
                fallbackName={currentUser.name}
                onCreateUser={handleCreateUser}
                onEditUser={handleEditUser}
                isCreating={userMutationPending}
              />
              <FormField
                control={form.control}
                name="boardId"
                render={({ field }) => (
                  <FormItem className="flex-none">
                    <Select onValueChange={field.onChange} value={field.value as string}>
                      <FormControl>
                        <SelectTrigger size="sm" className="text-xs">
                          <FolderIcon className="h-3.5 w-3.5 me-1 text-muted-foreground" />
                          <SelectValue
                            placeholder={intl.formatMessage({
                              id: 'admin.feedback.createPost.board',
                              defaultMessage: 'Board',
                            })}
                          >
                            {selectedBoard ? (
                              <span dir="auto">{selectedBoard.name}</span>
                            ) : (
                              intl.formatMessage({
                                id: 'admin.feedback.createPost.board',
                                defaultMessage: 'Board',
                              })
                            )}
                          </SelectValue>
                        </SelectTrigger>
                      </FormControl>
                      <SelectContent>
                        {boards.map((board) => (
                          <SelectItem key={board.id} value={board.id}>
                            <span dir="auto">{board.name}</span>
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name="statusId"
                render={({ field }) => (
                  <FormItem className="flex-none">
                    <Select
                      onValueChange={field.onChange}
                      value={field.value as string | undefined}
                    >
                      <FormControl>
                        <SelectTrigger size="sm" className="text-xs">
                          <SelectValue
                            placeholder={intl.formatMessage({
                              id: 'admin.feedback.createPost.status2',
                              defaultMessage: 'Status',
                            })}
                          >
                            {selectedStatus && (
                              <div className="flex items-center gap-1.5">
                                <span
                                  className="h-2 w-2 rounded-full shrink-0"
                                  style={{ backgroundColor: selectedStatus.color }}
                                />
                                <span dir="auto">{selectedStatus.name}</span>
                              </div>
                            )}
                          </SelectValue>
                        </SelectTrigger>
                      </FormControl>
                      <SelectContent>
                        {statuses.map((status) => (
                          <SelectItem key={status.id} value={status.id}>
                            <div className="flex items-center gap-1.5">
                              <span
                                className="h-2 w-2 rounded-full"
                                style={{ backgroundColor: status.color }}
                              />
                              <span dir="auto">{status.name}</span>
                            </div>
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </FormItem>
                )}
              />
              {tags.length > 0 && (
                <Controller
                  control={form.control}
                  name="tagIds"
                  render={({ field }) => {
                    const selectedIds = (field.value ?? []) as string[]
                    return (
                      <div className="flex flex-wrap gap-1">
                        {tags.map((tag) => {
                          const isSelected = selectedIds.includes(tag.id)
                          return (
                            <Badge
                              key={tag.id}
                              variant="secondary"
                              className={cn(
                                'cursor-pointer text-[11px] transition-colors',
                                isSelected
                                  ? 'bg-foreground text-background hover:bg-foreground/90'
                                  : 'hover:bg-muted/80'
                              )}
                              onClick={() => {
                                if (isSelected) {
                                  field.onChange(selectedIds.filter((id) => id !== tag.id))
                                } else {
                                  field.onChange([...selectedIds, tag.id])
                                }
                              }}
                            >
                              <span dir="auto">{tag.name}</span>
                            </Badge>
                          )
                        })}
                      </div>
                    )
                  }}
                />
              )}
            </div>
          </div>

          <ModalFooter
            onCancel={() => setOpen(false)}
            submitLabel={
              createPostMutation.isPending
                ? intl.formatMessage({
                    id: 'admin.feedback.createPost.creating',
                    defaultMessage: 'Creating…',
                  })
                : intl.formatMessage({
                    id: 'admin.feedback.createPost.createPost',
                    defaultMessage: 'Create post',
                  })
            }
            isPending={createPostMutation.isPending}
            submitDisabled={attach.holdSubmit || mediaPending}
            hintAction={intl.formatMessage({
              id: 'admin.feedback.createPost.hintToCreate',
              defaultMessage: 'to create',
            })}
          />
        </form>
      </Form>
    </DialogContent>
  )
}
