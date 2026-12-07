import { useIntl } from 'react-intl'
import { createFileRoute, Navigate, redirect } from '@tanstack/react-router'
import { useRef } from 'react'
import { useSuspenseQuery } from '@tanstack/react-query'
import { z } from 'zod'
import { adminQueries } from '@/lib/client/queries/admin'
import { settingsQueries } from '@/lib/client/queries/settings'
import { SettingsPage } from '@/components/admin/settings/settings-page'
import { moduleCrumb } from '@/components/admin/settings/settings-nav-sections'
import { SettingsCard } from '@/components/admin/settings/settings-card'
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs'
import { boardTabSearch, type BoardTab } from '@/components/admin/settings/boards/board-tabs'
import { BoardGeneralForm } from '@/components/admin/settings/boards/board-general-form'
import { BoardAccessForm } from '@/components/admin/settings/boards/board-access-form'
import { BoardModerationForm } from '@/components/admin/settings/boards/board-moderation-form'
import { BoardImportSection } from '@/components/admin/settings/boards/board-import-section'
import { BoardExportSection } from '@/components/admin/settings/boards/board-export-section'
import { DeleteBoardForm } from '@/components/admin/settings/boards/delete-board-form'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { assertSettingsPageAccess } from '@/lib/shared/settings-page-access'
import { isProductEnabled } from '@/lib/shared/types/settings'
import { readBatch } from '@/lib/client/queries/read-batch'
import { seedAdminAreas } from '@/lib/shared/i18n'
import { settingsPageTitle } from '@/lib/shared/settings-pages'

const searchSchema = z.object({
  tab: boardTabSearch,
})

export const Route = createFileRoute('/admin/settings/boards/$slug')({
  validateSearch: searchSchema,
  beforeLoad: ({ context }) => {
    if (!isProductEnabled(context.settings?.featureFlags, 'feedback')) {
      throw redirect({ to: '/admin/settings/general' })
    }
  },
  loader: async ({ context, params }) => {
    assertSettingsPageAccess(context.permissions, '/admin/settings/boards/$slug')
    const { queryClient } = context
    // Warm both queries the board forms read so they render with real data
    // on first paint (no flash). portalConfig backs the Moderation tab's
    // inherit-from-workspace pills and the Access tab's workspace ceiling;
    // without prefetch the moderation pills flicker Off -> the real default.
    // portalConfig needs settings.manage, which board.manage does not imply;
    // without it the forms fall back to their defaults.
    const ensure = readBatch(queryClient)
    const [cachedBoards] = await Promise.all([
      ensure(adminQueries.boardsForSettings()),
      context.permissions?.includes(PERMISSIONS.SETTINGS_MANAGE)
        ? ensure(settingsQueries.portalConfig())
        : undefined,
    ])
    let boards = cachedBoards
    if (!boards.some((b) => b.slug === params.slug)) {
      boards = await queryClient.fetchQuery(adminQueries.boardsForSettings())
    }
    if (!boards.some((b) => b.slug === params.slug)) {
      throw redirect({ to: '/admin/settings/boards' })
    }
    return seedAdminAreas(context.personLocale, 'adminChannelSettings')
  },
  component: BoardSettingsPage,
})

const feedbackCrumb = moduleCrumb('/admin/settings/feedback')

function BoardSettingsPage() {
  const intl = useIntl()
  const { slug } = Route.useParams()
  const { tab } = Route.useSearch()
  const navigate = Route.useNavigate()
  const { data: boards } = useSuspenseQuery(adminQueries.boardsForSettings())
  const matchedBoard = boards.find((b) => b.slug === slug)
  const lastBoardRef = useRef(matchedBoard)
  if (matchedBoard) lastBoardRef.current = matchedBoard
  // A rename updates the slug in the cached list before the form navigates
  // to the new URL. Keep showing the same board (by id) until that lands,
  // instead of bouncing to the list.
  const heldBoard = lastBoardRef.current
  const currentBoard =
    matchedBoard ?? (heldBoard && boards.some((b) => b.id === heldBoard.id) ? heldBoard : undefined)
  const selectedTab: BoardTab = tab ?? 'general'

  if (!currentBoard) {
    return <Navigate to="/admin/settings/boards" />
  }

  return (
    <SettingsPage
      title={currentBoard.name}
      crumbs={[
        // The module and the list, named as the settings nav names them.
        {
          ...feedbackCrumb,
          label: settingsPageTitle(intl, feedbackCrumb.to, feedbackCrumb.label),
        },
        {
          label: settingsPageTitle(intl, '/admin/settings/boards', 'Boards'),
          to: '/admin/settings/boards',
        },
      ]}
    >
      <Tabs
        value={selectedTab}
        onValueChange={(next) => {
          const nextTab = next as BoardTab
          void navigate({
            search: { tab: nextTab === 'general' ? undefined : nextTab },
            replace: true,
          })
        }}
        variant="line"
        className="space-y-6"
      >
        <TabsList>
          <TabsTrigger value="general">
            {intl.formatMessage({
              id: 'admin.settings.channels.boardPage.tabGeneral',
              defaultMessage: 'General',
            })}
          </TabsTrigger>
          <TabsTrigger value="access">
            {intl.formatMessage({
              id: 'admin.settings.channels.boardPage.tabAccess',
              defaultMessage: 'Access',
            })}
          </TabsTrigger>
          <TabsTrigger value="moderation">
            {intl.formatMessage({
              id: 'admin.settings.channels.boardPage.tabModeration',
              defaultMessage: 'Moderation',
            })}
          </TabsTrigger>
          <TabsTrigger value="data">
            {intl.formatMessage({
              id: 'admin.settings.channels.boardPage.tabData',
              defaultMessage: 'Data',
            })}
          </TabsTrigger>
        </TabsList>

        <TabsContent value="general" className="space-y-6">
          <SettingsCard>
            <BoardGeneralForm key={currentBoard.id} board={currentBoard} />
          </SettingsCard>

          <SettingsCard
            title={intl.formatMessage({
              id: 'admin.settings.channels.boardPage.dangerZone',
              defaultMessage: 'Danger zone',
            })}
            variant="danger"
          >
            <DeleteBoardForm key={currentBoard.id} board={currentBoard} />
          </SettingsCard>
        </TabsContent>

        <TabsContent value="access">
          <SettingsCard>
            <BoardAccessForm key={currentBoard.id} board={currentBoard} />
          </SettingsCard>
        </TabsContent>

        <TabsContent value="moderation">
          <SettingsCard>
            <BoardModerationForm key={currentBoard.id} board={currentBoard} />
          </SettingsCard>
        </TabsContent>

        <TabsContent value="data" className="space-y-6">
          <SettingsCard
            title={intl.formatMessage({
              id: 'admin.settings.channels.boardPage.import',
              defaultMessage: 'Import',
            })}
          >
            <BoardImportSection boardId={currentBoard.id} />
          </SettingsCard>
          <SettingsCard
            title={intl.formatMessage({
              id: 'admin.settings.channels.boardPage.export',
              defaultMessage: 'Export',
            })}
          >
            <BoardExportSection boardId={currentBoard.id} />
          </SettingsCard>
        </TabsContent>
      </Tabs>
    </SettingsPage>
  )
}
