import type { MessageDescriptor } from 'react-intl'
import { useOptionalIntl } from '@/components/ui/use-optional-intl'
import { Fragment, Suspense, lazy, useState } from 'react'
import { AreaMessages } from '@/components/shared/area-messages'
import { useNavigate, useRouteContext } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { ChevronDownIcon } from '@heroicons/react/24/solid'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { adminQueries } from '@/lib/client/queries/admin'
import { homeActionGroups, type HomeActionId } from '@/lib/shared/admin-home'
import type { ProductId } from '@/lib/shared/types/settings'
import type { FeatureFlags } from '@/lib/shared/types/settings'
import type { TicketId } from '@quackback/ids'

const CreatePostDialog = lazy(() =>
  import('@/components/admin/feedback/create-post-dialog').then((module) => ({
    default: module.CreatePostDialog,
  }))
)
const CreateChangelogDialog = lazy(() =>
  import('@/components/admin/changelog/create-changelog-dialog').then((module) => ({
    default: module.CreateChangelogDialog,
  }))
)
const CreateArticleDialog = lazy(() =>
  import('@/components/admin/help-center/create-article-dialog').then((module) => ({
    default: module.CreateArticleDialog,
  }))
)
const NewConversationDialog = lazy(() =>
  import('@/components/admin/conversation/new-conversation-dialog').then((module) => ({
    default: module.NewConversationDialog,
  }))
)
const CreateTicketDialog = lazy(() =>
  import('@/components/admin/inbox/create-ticket-dialog').then((module) => ({
    default: module.CreateTicketDialog,
  }))
)
const ReportIncidentDialog = lazy(() =>
  import('@/components/admin/status/status-report-incident-dialog').then((module) => ({
    default: module.ReportIncidentDialog,
  }))
)

/** Each module's name over its actions, as Settings > General names it. */
const GROUP_LABELS: Record<ProductId, MessageDescriptor> = {
  feedback: { id: 'admin.overview.actions.groupFeedback', defaultMessage: 'Feedback & Roadmaps' },
  support: { id: 'admin.overview.actions.groupSupport', defaultMessage: 'Support' },
  helpCenter: { id: 'admin.overview.actions.groupHelpCenter', defaultMessage: 'Help Center' },
  changelog: { id: 'admin.overview.actions.groupChangelog', defaultMessage: 'Changelog' },
  status: { id: 'admin.overview.actions.groupStatus', defaultMessage: 'Status' },
}

const ACTION_LABELS: Record<HomeActionId, MessageDescriptor> = {
  'new-post': { id: 'admin.overview.actions.newPost', defaultMessage: 'New post' },
  'new-changelog': { id: 'admin.overview.actions.newChangelog', defaultMessage: 'New changelog' },
  'new-conversation': {
    id: 'admin.overview.actions.newConversation',
    defaultMessage: 'New conversation',
  },
  'new-ticket': { id: 'admin.overview.actions.newTicket', defaultMessage: 'New ticket' },
  'new-article': { id: 'admin.overview.actions.newArticle', defaultMessage: 'New article' },
  'report-incident': {
    id: 'admin.overview.actions.reportIncident',
    defaultMessage: 'Report incident',
  },
}

export function HomeActions({ flags }: { flags: Partial<FeatureFlags> | undefined }) {
  const intl = useOptionalIntl()
  const groups = homeActionGroups(flags)
  const [action, setAction] = useState<HomeActionId | null>(null)
  const close = () => setAction(null)

  if (groups.length === 0) return null

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="outline" size="sm">
            {intl.formatMessage({
              id: 'admin.shell.homeActions.actions',
              defaultMessage: 'Actions',
            })}
            <ChevronDownIcon className="size-3.5" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-56">
          {groups.map((group, index) => (
            <Fragment key={group.productId}>
              {index > 0 ? <DropdownMenuSeparator /> : null}
              <DropdownMenuGroup>
                <DropdownMenuLabel className="text-muted-foreground">
                  {intl.formatMessage(GROUP_LABELS[group.productId])}
                </DropdownMenuLabel>
                {group.actions.map((item) => (
                  <DropdownMenuItem key={item.id} onClick={() => setAction(item.id)}>
                    {intl.formatMessage(ACTION_LABELS[item.id])}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuGroup>
            </Fragment>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
      {action ? (
        <Suspense fallback={null}>
          {action === 'new-post' ? <HomeCreatePost onClose={close} /> : null}
          {action === 'new-changelog' ? (
            <AreaMessages area="adminProduct">
              <CreateChangelogDialog open onOpenChange={(open) => !open && close()} />
            </AreaMessages>
          ) : null}
          {action === 'new-conversation' ? (
            <NewConversationDialog open onOpenChange={(open) => !open && close()} />
          ) : null}
          {action === 'new-ticket' ? <HomeCreateTicket onClose={close} /> : null}
          {action === 'new-article' ? (
            <AreaMessages area="adminHelpCenter">
              <CreateArticleDialog open onOpenChange={(open) => !open && close()} />
            </AreaMessages>
          ) : null}
          {action === 'report-incident' ? (
            <AreaMessages area="adminHelpCenter">
              <ReportIncidentDialog open onOpenChange={(open) => !open && close()} />
            </AreaMessages>
          ) : null}
        </Suspense>
      ) : null}
    </>
  )
}

function HomeCreatePost({ onClose }: { onClose: () => void }) {
  const user = useRouteContext({ from: '/admin', select: (context) => context.user })
  const principal = useRouteContext({ from: '/admin', select: (context) => context.principal })
  const boards = useQuery(adminQueries.boards())
  const tags = useQuery(adminQueries.tags())
  const statuses = useQuery(adminQueries.statuses())

  if (!user || !principal || !boards.data || !tags.data || !statuses.data) return null

  // Home has no product strings of its own; the dialog loads them as it opens.
  return (
    <AreaMessages area="adminProduct">
      <CreatePostDialog
        open
        onOpenChange={(open) => !open && onClose()}
        boards={boards.data}
        tags={tags.data}
        statuses={statuses.data}
        currentUser={{
          name: user.name,
          email: user.email ?? '',
          principalId: principal.id,
        }}
      />
    </AreaMessages>
  )
}

function HomeCreateTicket({ onClose }: { onClose: () => void }) {
  const navigate = useNavigate()
  return (
    <CreateTicketDialog
      open
      onOpenChange={(open) => !open && onClose()}
      onCreated={(id: TicketId) => {
        void navigate({ to: '/admin/inbox', search: { i: id } })
      }}
    />
  )
}
