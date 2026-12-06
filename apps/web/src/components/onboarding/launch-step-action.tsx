import { AreaMessages } from '@/components/shared/area-messages'
import { lazy, Suspense, useState, type ReactNode } from 'react'
import { Link, useNavigate } from '@tanstack/react-router'
import { FormattedMessage, useIntl } from 'react-intl'
import { useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import {
  ActivationActionButton,
  copyWithFallback,
} from '@/components/admin/activation-action-button'
import { copyBoardLinkAction } from '@/lib/shared/activation-action'
import { ClipboardDocumentIcon } from '@heroicons/react/24/outline'
import {
  markHelpCenterLinkCopiedFn,
  markStatusLinkCopiedFn,
} from '@/lib/server/functions/activation'
import { sendTestStatusEmailFn, tryFeedbackFn, tryMessengerFn } from '@/lib/server/functions/try-it'
import { useBaseUrl } from '@/lib/client/hooks/use-root-context'
import { BRAND_STEP_ID, type LaunchStatus, type LaunchTask } from '@/lib/shared/launch-checklist'
import { openGoingLiveSheet } from './going-live-events'
import { BrandingStepAction } from './branding-step-action'

// The editor loads when the step opens it, not with every page that lists the step.
const CreateArticleDialog = lazy(() =>
  import('@/components/admin/help-center/create-article-dialog').then((module) => ({
    default: module.CreateArticleDialog,
  }))
)

/**
 * Opens the article editor in place: setup seeded a category, so the first
 * article saves. Publishing keeps the person where they are, says so, and
 * lets the plan move on to its next step there.
 */
function WriteArticleButton({ variant }: { variant: 'default' | 'outline' }) {
  const intl = useIntl()
  const queryClient = useQueryClient()
  const [open, setOpen] = useState(false)
  return (
    <>
      <Button size="sm" variant={variant} onClick={() => setOpen(true)}>
        <FormattedMessage id="onboarding.launch.writeArticle" defaultMessage="Write article" />
      </Button>
      {open ? (
        <Suspense fallback={null}>
          <AreaMessages area="adminHelpCenter">
            <CreateArticleDialog
              open
              onOpenChange={setOpen}
              onPublished={() => {
                toast.success(
                  intl.formatMessage({
                    id: 'onboarding.launch.articlePublished',
                    defaultMessage: 'Article published',
                  })
                )
                void queryClient.invalidateQueries({ queryKey: ['admin', 'onboarding'] })
                // The article is real data: Home's counts catch up too.
                void queryClient.invalidateQueries({ queryKey: ['admin', 'overview'] })
              }}
            />
          </AreaMessages>
        </Suspense>
      ) : null}
    </>
  )
}

/** The status page's public address on the portal. */
export function statusPageUrl(baseUrl: string | undefined): string | null {
  if (!baseUrl) return null
  return new URL('/status', baseUrl).toString()
}

const PAGE_LINKS = {
  helpCenter: {
    path: '/hc',
    label: { id: 'onboarding.launch.copyHelpCenterLink', defaultMessage: 'Copy help center link' },
    copied: {
      id: 'onboarding.launch.helpCenterLinkCopied',
      defaultMessage: 'Help center link copied',
    },
    record: () => markHelpCenterLinkCopiedFn(),
  },
  status: {
    path: '/status',
    label: { id: 'onboarding.launch.copyStatusLink', defaultMessage: 'Copy status link' },
    copied: { id: 'onboarding.launch.statusLinkCopied', defaultMessage: 'Status page link copied' },
    record: () => markStatusLinkCopiedFn(),
  },
} as const

/**
 * Copies the help center or status page link, as often as it is wanted, and
 * records the first copy, which finishes the page's share step. The copy is
 * what the person asked for, so a record that fails does not undo it.
 */
export function CopyPageLinkButton({
  page,
  variant,
}: {
  page: keyof typeof PAGE_LINKS
  variant: 'default' | 'outline'
}) {
  const intl = useIntl()
  const baseUrl = useBaseUrl()
  const queryClient = useQueryClient()
  const [copying, setCopying] = useState(false)
  if (!baseUrl) return null
  const link = PAGE_LINKS[page]
  return (
    <Button
      type="button"
      size="sm"
      variant={variant}
      className="h-8"
      disabled={copying}
      onClick={async () => {
        setCopying(true)
        try {
          await copyWithFallback(new URL(link.path, baseUrl).toString())
        } catch {
          toast.error(
            intl.formatMessage({
              id: 'onboarding.launch.copyFailed',
              defaultMessage: 'Could not copy the link. Try again.',
            })
          )
          setCopying(false)
          return
        }
        toast.success(intl.formatMessage(link.copied))
        try {
          await link.record()
          await queryClient.invalidateQueries({ queryKey: ['admin', 'onboarding'] })
        } catch {
          // Someone who may not record the step still got their link.
        } finally {
          setCopying(false)
        }
      }}
    >
      <ClipboardDocumentIcon aria-hidden="true" />
      <FormattedMessage {...link.label} />
    </Button>
  )
}

/** Shows what went wrong trying a module, in words the person can act on. */
function tryFailed(intl: ReturnType<typeof useIntl>) {
  toast.error(
    intl.formatMessage({
      id: 'onboarding.try.failed',
      defaultMessage: 'That didn’t work. Try again in a moment.',
    })
  )
}

/** Posts a test idea as the test customer, or opens the one already posted. */
function TryFeedbackButton({
  task,
  variant,
}: {
  task: LaunchTask
  variant: 'default' | 'outline'
}) {
  const intl = useIntl()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const [pending, setPending] = useState(false)
  return (
    <Button
      size="sm"
      variant={variant}
      disabled={pending}
      onClick={async () => {
        setPending(true)
        try {
          const { postId } = await tryFeedbackFn()
          void queryClient.invalidateQueries({ queryKey: ['admin', 'onboarding'] })
          await navigate({ to: '/admin/feedback', search: { post: postId } as never })
        } catch {
          tryFailed(intl)
        } finally {
          setPending(false)
        }
      }}
    >
      {task.variant === 'posted' ? (
        <FormattedMessage id="onboarding.try.feedback.open" defaultMessage="Open test idea" />
      ) : (
        <FormattedMessage id="onboarding.try.feedback.start" defaultMessage="Post a test idea" />
      )}
    </Button>
  )
}

/** Sends a test message as the test customer, or opens the latest one, in the inbox's Test view. */
function TryMessengerButton({
  opened,
  variant,
}: {
  /** A test message was already sent: the button opens it. */
  opened: boolean
  variant: 'default' | 'outline'
}) {
  const intl = useIntl()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const [pending, setPending] = useState(false)
  return (
    <Button
      size="sm"
      variant={variant}
      disabled={pending}
      onClick={async () => {
        setPending(true)
        try {
          const { conversationId } = await tryMessengerFn()
          void queryClient.invalidateQueries({ queryKey: ['admin', 'onboarding'] })
          await navigate({
            to: '/admin/inbox',
            search: { view: 'test', i: conversationId } as never,
          })
        } catch {
          tryFailed(intl)
        } finally {
          setPending(false)
        }
      }}
    >
      {opened ? (
        <FormattedMessage id="onboarding.try.support.open" defaultMessage="Open test message" />
      ) : (
        <FormattedMessage id="onboarding.try.support.start" defaultMessage="Send a test message" />
      )}
    </Button>
  )
}

/** Emails the person what status page subscribers get, and says where it went. */
function TryStatusEmailButton({ variant }: { variant: 'default' | 'outline' }) {
  const intl = useIntl()
  const queryClient = useQueryClient()
  const [pending, setPending] = useState(false)
  return (
    <Button
      size="sm"
      variant={variant}
      disabled={pending}
      onClick={async () => {
        setPending(true)
        try {
          const { sentTo } = await sendTestStatusEmailFn()
          await queryClient.invalidateQueries({ queryKey: ['admin', 'onboarding'] })
          toast.success(
            intl.formatMessage(
              {
                id: 'onboarding.try.status.sent',
                defaultMessage: 'Sent to {email}. Check your inbox.',
              },
              { email: sentTo }
            )
          )
        } catch {
          tryFailed(intl)
        } finally {
          setPending(false)
        }
      }}
    >
      <FormattedMessage id="onboarding.try.status.start" defaultMessage="Send me a test email" />
    </Button>
  )
}

/**
 * The one action a launch step offers: copy the board or status link, create
 * the board, import the brand from the website, open the sheet that does the
 * step in place, or open the page that does it. The automatic first win takes
 * its action from the caller. Null for a step that is done, skipped or blocked.
 */
export function LaunchStepAction({
  task,
  status,
  primary,
  pending = false,
  firstWinAction,
  brandClassName,
  onCreateBoard,
}: {
  task: LaunchTask
  status: LaunchStatus
  primary: boolean
  pending?: boolean
  firstWinAction?: ReactNode
  /** Lays the brand step's actions out for the caller, such as on a line of their own. */
  brandClassName?: string
  onCreateBoard: () => void
}): ReactNode {
  if (task.isCompleted || task.isSkipped || task.availability === 'blocked') return null
  if (task.classification === 'first_win') return firstWinAction ?? null
  const variant = primary ? 'default' : 'outline'
  const copy =
    task.id === 'distribute-feedback' ? copyBoardLinkAction('product_feedback', status) : null
  if (copy) {
    return (
      <ActivationActionButton
        action={copy}
        surface="launch_plan"
        variant={variant}
        className="h-8"
      />
    )
  }
  if (task.id === 'share-status-page') return <CopyPageLinkButton page="status" variant={variant} />
  if (task.id === 'share-help-center') {
    return <CopyPageLinkButton page="helpCenter" variant={variant} />
  }
  if (task.id === 'try-feedback') return <TryFeedbackButton task={task} variant={variant} />
  if (task.id === 'try-messenger') {
    return <TryMessengerButton opened={task.variant === 'sent'} variant={variant} />
  }
  if (task.id === 'set-up-quinn' && task.variant === 'answer') {
    return <TryMessengerButton opened={Boolean(status.tried?.supportStarted)} variant={variant} />
  }
  if (task.id === 'try-status-email' && task.variant !== 'noService') {
    return <TryStatusEmailButton variant={variant} />
  }
  if (task.id === 'help-article') return <WriteArticleButton variant={variant} />
  // The brand step imports from the website.
  if (task.id === BRAND_STEP_ID && task.href) {
    return (
      <BrandingStepAction
        domain={status.brandDomain}
        variant={variant}
        className={brandClassName}
      />
    )
  }
  if (task.id === 'create-board') {
    return (
      <Button size="sm" variant={variant} disabled={pending} onClick={onCreateBoard}>
        <FormattedMessage id="onboarding.launch.start" defaultMessage="Start" />
      </Button>
    )
  }
  if (task.sheet) {
    const sheet = task.sheet
    return (
      <Button size="sm" variant={variant} onClick={() => openGoingLiveSheet(sheet)}>
        <FormattedMessage id="onboarding.launch.start" defaultMessage="Start" />
      </Button>
    )
  }
  if (!task.href) return null
  return (
    <Button asChild size="sm" variant={variant}>
      <Link to={task.href} search={task.search as never}>
        <FormattedMessage id="onboarding.launch.start" defaultMessage="Start" />
      </Link>
    </Button>
  )
}
