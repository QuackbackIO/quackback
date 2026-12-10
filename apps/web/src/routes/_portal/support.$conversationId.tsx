import { createFileRoute, Navigate, useNavigate, useLoaderData } from '@tanstack/react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useCallback } from 'react'
import { FormattedMessage, useIntl } from 'react-intl'
import { ChatBubbleLeftRightIcon } from '@heroicons/react/24/outline'
import type { ConversationId } from '@quackback/ids'
import { Button } from '@/components/ui/button'
import { BackLink } from '@/components/ui/back-link'
import { EmptyState } from '@/components/shared/empty-state'
import { VisitorConversationThread } from '@/components/shared/conversation/visitor-conversation-thread'
import { useAuthPopoverSafe } from '@/components/auth/auth-popover-context'
import { usePortalFileUpload } from '@/lib/client/hooks/use-file-upload'
import {
  getConversationPresenceFn,
  getWidgetTeamAvatarsFn,
} from '@/lib/server/functions/conversation'
import {
  CONVERSATION_PRESENCE_POLL_MS,
  type ConversationPresence,
} from '@/lib/shared/conversation/presence'
import {
  PORTAL_CONVERSATION_PRESENCE_QUERY_KEY,
  PORTAL_MY_CONVERSATIONS_QUERY_KEY,
  PORTAL_TEAM_AVATARS_QUERY_KEY,
} from '@/lib/client/queries/portal-support'
import { isPortalSupportSurfaceEnabled } from '@/lib/shared/support-surfaces'
import { useSessionContext, useWorkspaceSettings } from '@/lib/client/hooks/use-root-context'

type PortalSettings = ReturnType<typeof useWorkspaceSettings>

/** Whether the thread header may show teammate faces. The header shows them
 *  only while the team fronts the thread, which the thread load decides from
 *  whether the AI agent answers right now, so only the avatar setting is read
 *  here. */
function showsTeamFaces(widget: NonNullable<PortalSettings>['publicWidgetConfig'] | undefined) {
  return widget?.home?.showTeamAvatars ?? true
}

const teamAvatarsQuery = () => ({
  queryKey: PORTAL_TEAM_AVATARS_QUERY_KEY,
  queryFn: () => getWidgetTeamAvatarsFn(),
  staleTime: 5 * 60_000,
})

export const Route = createFileRoute('/_portal/support/$conversationId')({
  // Seed the faces before render so the header does not shift when they
  // arrive. Best effort: a failed read leaves the client query to retry.
  loader: async ({ context }) => {
    const user = context.session?.user
    if (
      !user ||
      user.principalType === 'anonymous' ||
      !showsTeamFaces(context.settings?.publicWidgetConfig)
    )
      return
    await context.queryClient.ensureQueryData(teamAvatarsQuery()).catch(() => {})
  },
  component: SupportThreadPage,
})

const OFFLINE: ConversationPresence = {
  agentsOnline: false,
  withinOfficeHours: null,
  nextOpenAt: null,
}

function SupportThreadPage() {
  const intl = useIntl()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { conversationId } = Route.useParams()
  const session = useSessionContext()
  const settings = useWorkspaceSettings()
  const portalLoader = useLoaderData({ from: '/_portal' })
  const portalAvatar =
    portalLoader && 'initialUserData' in portalLoader
      ? (portalLoader.initialUserData?.avatarUrl ?? null)
      : null
  const authPopover = useAuthPopoverSafe()
  const { upload } = usePortalFileUpload()

  // Converged Messages: ticket pairs open here too, so a tickets-enabled
  // workspace keeps this route alive even with the messenger/portal-support
  // toggle off (email-first workspaces reply to their ticket threads here).
  const supportEnabled = isPortalSupportSurfaceEnabled(
    settings?.featureFlags,
    settings?.portalConfig
  )

  const user = session?.user
  const isLoggedIn = !!user && user.principalType !== 'anonymous'

  // Team availability for the thread header — portal twin of the widget's
  // shared presence query (cookie-authed, so no headers needed).
  const presenceQuery = useQuery({
    queryKey: PORTAL_CONVERSATION_PRESENCE_QUERY_KEY,
    queryFn: () => getConversationPresenceFn(),
    enabled: supportEnabled && isLoggedIn,
    refetchInterval: CONVERSATION_PRESENCE_POLL_MS,
    staleTime: CONVERSATION_PRESENCE_POLL_MS,
  })

  // Teammate faces for the thread header: the same few the widget shows.
  // None when they are switched off (cached faces never linger).
  const messengerConfig = settings?.publicWidgetConfig?.messenger
  const showTeam = showsTeamFaces(settings?.publicWidgetConfig)
  const teamQuery = useQuery({
    ...teamAvatarsQuery(),
    enabled: supportEnabled && isLoggedIn && showTeam,
  })

  // The first send creates the thread: move /support/new → /support/<id> so a
  // refresh resumes the same conversation, and refresh the list + badge.
  const onConversationStarted = useCallback(
    (id: ConversationId) => {
      void queryClient.invalidateQueries({ queryKey: PORTAL_MY_CONVERSATIONS_QUERY_KEY })
      void navigate({
        to: '/support/$conversationId',
        params: { conversationId: id },
        replace: true,
      })
    },
    [navigate, queryClient]
  )

  if (!supportEnabled) {
    return <Navigate to="/" />
  }

  return (
    // Same container as the feedback/roadmap pages (max-w-6xl), sized to the
    // viewport so the thread fills the page instead of floating in a strip.
    <div className="mx-auto flex h-[calc(100dvh-7rem)] min-h-0 w-full max-w-6xl flex-col px-4 py-6 sm:px-6">
      <div className="mb-3 shrink-0">
        <BackLink to="/support">
          <FormattedMessage id="portal.support.back" defaultMessage="All conversations" />
        </BackLink>
      </div>

      {!isLoggedIn ? (
        <EmptyState
          icon={ChatBubbleLeftRightIcon}
          title={intl.formatMessage({
            id: 'portal.support.signIn.title',
            defaultMessage: 'Sign in to view your conversations',
          })}
          description={intl.formatMessage({
            id: 'portal.support.signIn.body',
            defaultMessage: 'Your support conversations are tied to your account.',
          })}
          action={
            authPopover ? (
              <Button onClick={() => authPopover.openAuthPopover({ mode: 'login' })}>
                <FormattedMessage id="portal.support.signIn.cta" defaultMessage="Log in" />
              </Button>
            ) : undefined
          }
        />
      ) : (
        <div className="min-h-0 flex-1 overflow-hidden rounded-xl border border-border bg-card">
          <VisitorConversationThread
            // Remount when switching threads so per-thread state never bleeds.
            key={conversationId}
            conversationTarget={
              conversationId === 'new' ? 'new' : (conversationId as ConversationId)
            }
            linkPreviews={!!settings?.featureFlags?.supportInbox}
            currentUser={user ? { name: user.name, avatarUrl: portalAvatar ?? user.image } : null}
            uploadFile={upload}
            presence={presenceQuery.data ?? OFFLINE}
            team={showTeam ? teamQuery.data : undefined}
            replyTime={messengerConfig?.replyTime}
            embedOpenMode="navigate"
            onConversationStarted={onConversationStarted}
          />
        </div>
      )}
    </div>
  )
}
