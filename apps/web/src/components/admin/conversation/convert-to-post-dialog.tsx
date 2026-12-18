import { useOptionalIntl } from '@/components/ui/use-optional-intl'
import { lazy, memo, Suspense, useEffect, useMemo, useState } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { toast } from 'sonner'
import {
  ArrowTopRightOnSquareIcon,
  ChatBubbleLeftRightIcon,
  ChevronUpIcon,
} from '@heroicons/react/24/solid'
import type { BoardId, ConversationId, PostId } from '@quackback/ids'
import {
  captureVisitorContactEmailFn,
  createPostFromConversationFn,
  listConversationFilesForPostFn,
  sharePostFn,
} from '@/lib/server/functions/conversation'
import {
  attachmentRefusalCodeOf,
  throwIfAttachmentRefusal,
} from '@/lib/shared/files/attachment-refusal'
import { MAX_OWNER_ATTACHMENTS } from '@/lib/shared/files/file-types'
import { findSimilarPostsFn } from '@/lib/server/functions/public-posts'
import { adminQueries } from '@/lib/client/queries/admin'
import { useDebouncedValue } from '@/lib/client/hooks/use-debounced-value'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'

// The file ticks load with the first conversation that has files to offer.
const ConvertToPostFiles = lazy(() => import('./convert-to-post-files'))

interface ConvertToPostDialogProps {
  conversationId: ConversationId
  defaultTitle: string
  defaultContent: string
  /** Pre-select this board when the dialog opens (e.g. an AI suggestion's
   *  board). Falls back to the first board when unset or not a real board. */
  defaultBoardId?: string
  /** When the visitor is anonymous and has no contact email on file, offer an
   *  optional inline email field so post status updates can reach them. */
  visitorIsAnonymous?: boolean
  /** The visitor's contact email if already known (hides the capture field). */
  visitorContactEmail?: string | null
  onConverted?: () => void
  /** Controlled open state. Omit for an uncontrolled dialog with its own trigger. */
  open?: boolean
  onOpenChange?: (open: boolean) => void
}

/** Agent action: turn the conversation into a feedback post (new or upvote). */
export const ConvertToPostDialog = memo(function ConvertToPostDialog({
  conversationId,
  defaultTitle,
  defaultContent,
  defaultBoardId,
  visitorIsAnonymous,
  visitorContactEmail,
  onConverted,
  open: controlledOpen,
  onOpenChange,
}: ConvertToPostDialogProps) {
  const intl = useOptionalIntl()
  const [internalOpen, setInternalOpen] = useState(false)
  const open = controlledOpen ?? internalOpen
  const setOpen = onOpenChange ?? setInternalOpen
  const [title, setTitle] = useState(defaultTitle)
  const [content, setContent] = useState(defaultContent)
  const [boardId, setBoardId] = useState<string>('')
  const [captureEmail, setCaptureEmail] = useState('')
  // Files to carry onto the new post: none until the agent ticks one.
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set())
  // Offer the optional email field only for an anonymous visitor with no email
  // on file — that's the only case a contact address is worth capturing.
  const showEmailCapture = Boolean(visitorIsAnonymous) && !visitorContactEmail

  // Reset the draft to the conversation's content each time the dialog opens.
  // A supplied defaultBoardId seeds the board too (validated against the loaded
  // boards in the effect below).
  useEffect(() => {
    if (open) {
      setTitle(defaultTitle)
      setContent(defaultContent)
      setCaptureEmail('')
      setTicked(new Set())
      if (defaultBoardId) setBoardId(defaultBoardId)
    }
  }, [open, defaultTitle, defaultContent, defaultBoardId])

  // The dialog stays mounted, closed, beside every open conversation; the
  // board picker only needs the boards once it opens.
  const { data: boards = [] } = useQuery({ ...adminQueries.boards(), enabled: open })
  // Default/repair the board selection: fall back to the first board when none
  // is chosen yet or the seeded id isn't a real board.
  useEffect(() => {
    if (boards.length === 0) return
    if (!boardId || !boards.some((b) => (b.id as string) === boardId)) {
      setBoardId(boards[0].id as string)
    }
  }, [boards, boardId])

  // The files on the conversation's customer-visible messages, once it opens.
  const { data: files = [] } = useQuery({
    queryKey: ['admin', 'inbox', 'convertFiles', conversationId],
    queryFn: () => listConversationFilesForPostFn({ data: { conversationId } }),
    enabled: open,
    staleTime: 30_000,
  })
  const tickedCount = files.filter((f) => ticked.has(f.fileId)).length
  const toggleFile = (fileId: string, on: boolean) =>
    setTicked((prev) => {
      const next = new Set(prev)
      if (on) next.add(fileId)
      else next.delete(fileId)
      return next
    })

  // Debounced dedupe: find existing posts similar to the draft title.
  const debouncedTitle = useDebouncedValue(title.trim(), 350)
  const { data: similar = [] } = useQuery({
    queryKey: ['admin', 'inbox', 'similar', debouncedTitle],
    queryFn: () => findSimilarPostsFn({ data: { title: debouncedTitle, limit: 4 } }),
    enabled: open && debouncedTitle.length >= 3,
    staleTime: 30_000,
  })

  const convert = useMutation({
    mutationFn: async (vars: { asUpvoteOfPostId?: PostId; sourceMessageContent?: string }) =>
      throwIfAttachmentRefusal(
        await createPostFromConversationFn({
          data: {
            conversationId,
            boardId: boardId as BoardId,
            title: title.trim(),
            content: content.trim() || undefined,
            asUpvoteOfPostId: vars.asUpvoteOfPostId,
            sourceMessageContent: vars.sourceMessageContent,
            // Files go only on a new post, never onto one being upvoted, and
            // only those the conversation still offers.
            fileIds: vars.asUpvoteOfPostId
              ? undefined
              : files.filter((f) => ticked.has(f.fileId)).map((f) => f.fileId),
          },
        })
      ),
    onSuccess: (res) => {
      toast.success(
        intl.formatMessage(
          res.created
            ? {
                id: 'admin.inbox.convertToPostDialog.created',
                defaultMessage: 'Post created from conversation',
              }
            : {
                id: 'admin.inbox.convertToPostDialog.upvoted',
                defaultMessage: 'Upvoted existing post',
              }
        )
      )
      setOpen(false)
      onConverted?.()
    },
    onError: (error) => {
      const refusal = attachmentRefusalCodeOf(error)
      if (refusal) {
        toast.error(
          refusal === 'TOO_MANY_ATTACHMENTS'
            ? intl.formatMessage(
                { id: 'files.tray.capReached', defaultMessage: 'You can attach up to {max} files' },
                { max: MAX_OWNER_ATTACHMENTS }
              )
            : refusal === 'FILE_EXPIRED'
              ? intl.formatMessage({
                  id: 'admin.inbox.convertToPostDialog.fileUnavailable',
                  defaultMessage: 'A file is no longer available.',
                })
              : intl.formatMessage({
                  id: 'admin.inbox.convertToPostDialog.fileInvalid',
                  defaultMessage: "A file can't be added to the post.",
                })
        )
        return
      }
      const testConversation =
        (error as { code?: string }).code === 'CANNOT_CONVERT_TEST_CONVERSATION' ||
        error.message === 'Test conversations cannot be tracked as feedback'
      toast.error(
        intl.formatMessage(
          testConversation
            ? {
                id: 'inbox.convert.error.testConversation',
                defaultMessage: 'Test conversations cannot be tracked as feedback.',
              }
            : {
                id: 'inbox.convert.error.failed',
                defaultMessage: 'Failed to convert conversation',
              }
        )
      )
    },
  })

  const share = useMutation({
    mutationFn: (postId: PostId) => sharePostFn({ data: { conversationId, postId } }),
    onSuccess: () => {
      toast.success(
        intl.formatMessage({
          id: 'admin.inbox.convertToPostDialog.postSharedInConversation',
          defaultMessage: 'Post shared in conversation',
        })
      )
      setOpen(false)
      onConverted?.()
    },
    onError: () =>
      toast.error(
        intl.formatMessage({
          id: 'admin.inbox.convertToPostDialog.failedToSharePost',
          defaultMessage: 'Failed to share post',
        })
      ),
  })

  // Best-effort contact-email capture: fired alongside a track action and never
  // awaited or surfaced as an error, so a failed/ignored email can't block the
  // post. The server normalizes + ignores anything that isn't plausibly one.
  const captureContact = useMutation({
    mutationFn: (email: string) =>
      captureVisitorContactEmailFn({ data: { conversationId, email } }),
  })

  // Capture the typed email if non-empty; a no-op otherwise (non-blocking).
  // The server normalises + ignores anything that isn't plausibly an address.
  const maybeCaptureEmail = () => {
    const trimmed = captureEmail.trim()
    if (showEmailCapture && trimmed) captureContact.mutate(trimmed)
  }

  const busy = convert.isPending || share.isPending
  // Title must be at least 3 characters before the action enables.
  const canCreate = useMemo(() => title.trim().length >= 3 && boardId, [title, boardId])

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      {controlledOpen === undefined && (
        <DialogTrigger asChild>
          <button
            type="button"
            className="inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium text-muted-foreground hover:bg-muted transition-colors"
          >
            <ArrowTopRightOnSquareIcon className="h-3.5 w-3.5" />{' '}
            {intl.formatMessage({
              id: 'admin.inbox.convertToPostDialog.trackAsFeedback',
              defaultMessage: 'Track as feedback',
            })}
          </button>
        </DialogTrigger>
      )}
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>
            {intl.formatMessage({
              id: 'admin.inbox.convertToPostDialog.trackAsAFeedback',
              defaultMessage: 'Track as a feedback post',
            })}
          </DialogTitle>
          <DialogDescription>
            {intl.formatMessage({
              id: 'admin.inbox.convertToPostDialog.createAPostFrom',
              defaultMessage:
                "Create a post from this conversation, attributed to the customer. They'll see it in the conversation and get status updates.",
            })}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="convert-board">
              {intl.formatMessage({
                id: 'admin.inbox.convertToPostDialog.board',
                defaultMessage: 'Board',
              })}
            </Label>
            <Select value={boardId} onValueChange={setBoardId}>
              <SelectTrigger id="convert-board">
                <SelectValue
                  placeholder={intl.formatMessage({
                    id: 'admin.inbox.convertToPostDialog.selectABoard',
                    defaultMessage: 'Select a board',
                  })}
                />
              </SelectTrigger>
              <SelectContent>
                {boards.map((b) => (
                  <SelectItem key={b.id} value={b.id as string}>
                    {b.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="convert-title">
              {intl.formatMessage({
                id: 'admin.inbox.convertToPostDialog.title',
                defaultMessage: 'Title',
              })}
            </Label>
            <Input
              id="convert-title"
              value={title}
              maxLength={200}
              onChange={(e) => setTitle(e.target.value)}
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="convert-content">
              {intl.formatMessage({
                id: 'admin.inbox.convertToPostDialog.details',
                defaultMessage: 'Details',
              })}
            </Label>
            <Textarea
              id="convert-content"
              value={content}
              maxLength={10000}
              rows={4}
              onChange={(e) => setContent(e.target.value)}
            />
          </div>

          {files.length > 0 && (
            <Suspense fallback={null}>
              <ConvertToPostFiles
                files={files}
                ticked={ticked}
                atCap={tickedCount >= MAX_OWNER_ATTACHMENTS}
                onToggle={toggleFile}
                disabled={convert.isPending || share.isPending}
              />
            </Suspense>
          )}

          {showEmailCapture && (
            <div className="space-y-1.5">
              <Label htmlFor="convert-contact-email">
                {intl.formatMessage({
                  id: 'admin.inbox.convertToPostDialog.captureAnEmailSo',
                  defaultMessage: 'Capture an email so the visitor gets status updates (optional)',
                })}
              </Label>
              <Input
                id="convert-contact-email"
                type="email"
                value={captureEmail}
                maxLength={320}
                placeholder={intl.formatMessage({
                  id: 'admin.inbox.convertToPostDialog.visitorExampleCom',
                  defaultMessage: 'visitor@example.com',
                })}
                onChange={(e) => setCaptureEmail(e.target.value)}
              />
            </div>
          )}

          {similar.length > 0 && (
            <div className="rounded-lg border border-border/60 p-2.5">
              <p className="mb-1.5 text-xs font-medium text-muted-foreground">
                {intl.formatMessage({
                  id: 'admin.inbox.convertToPostDialog.similarPostsUpvoteInstead',
                  defaultMessage: 'Similar posts: upvote instead of creating a duplicate?',
                })}
              </p>
              <p className="text-xs text-muted-foreground">
                {intl.formatMessage({
                  id: 'admin.inbox.similarHint.effects',
                  defaultMessage:
                    'Upvote adds the customer’s vote. Share sends the existing post into the conversation.',
                })}
              </p>
              {tickedCount > 0 && (
                <p className="mb-1.5 text-xs text-muted-foreground">
                  {intl.formatMessage({
                    id: 'admin.inbox.convertToPostDialog.filesNewPostOnly',
                    defaultMessage: 'Files are added only to a new post.',
                  })}
                </p>
              )}
              <div className="flex flex-col gap-1">
                {similar.map((p) => (
                  <div key={p.id} className="flex items-center gap-2">
                    <span className="flex-1 truncate text-sm">{p.title}</span>
                    <span className="text-xs text-muted-foreground">{p.voteCount}▲</span>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={busy}
                      onClick={() => {
                        maybeCaptureEmail()
                        convert.mutate({
                          asUpvoteOfPostId: p.id as PostId,
                          sourceMessageContent: defaultContent,
                        })
                      }}
                    >
                      <ChevronUpIcon className="h-3.5 w-3.5" />{' '}
                      {intl.formatMessage({
                        id: 'admin.inbox.convertToPostDialog.upvote',
                        defaultMessage: 'Upvote',
                      })}
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      disabled={busy}
                      onClick={() => share.mutate(p.id as PostId)}
                    >
                      <ChatBubbleLeftRightIcon className="h-3.5 w-3.5" />{' '}
                      {intl.formatMessage({
                        id: 'admin.inbox.convertToPostDialog.share',
                        defaultMessage: 'Share',
                      })}
                    </Button>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        <DialogFooter>
          <Button type="button" variant="ghost" onClick={() => setOpen(false)}>
            {intl.formatMessage({
              id: 'admin.inbox.convertToPostDialog.cancel',
              defaultMessage: 'Cancel',
            })}
          </Button>
          <Button
            type="button"
            disabled={!canCreate || busy}
            onClick={() => {
              maybeCaptureEmail()
              convert.mutate({})
            }}
          >
            {intl.formatMessage({
              id: 'admin.inbox.convertToPostDialog.trackAsFeedback',
              defaultMessage: 'Track as feedback',
            })}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
})
