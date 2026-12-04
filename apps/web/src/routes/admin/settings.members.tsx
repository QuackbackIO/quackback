import { useIntl } from 'react-intl'
import { createFileRoute } from '@tanstack/react-router'
import { z } from 'zod'
import type { UserId, PrincipalId } from '@quackback/ids'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { assertSettingsPageAccess } from '@/lib/shared/settings-page-access'
import { settingsQueries } from '@/lib/client/queries/settings'
import { readBatch } from '@/lib/client/queries/read-batch'
import { SettingsPage } from '@/components/admin/settings/settings-page'
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs'
import { MembersTab } from '@/components/admin/settings/team/members-tab'
import { TeamsTab } from '@/components/admin/settings/teams/teams-tab'
import { RolesTab } from '@/components/admin/settings/team/roles-tab'
import { adminPageHead } from '@/lib/client/admin-head'
import { seedAdminAreas } from '@/lib/shared/i18n'

const TABS = ['members', 'teams', 'roles'] as const
type MembersPageTab = (typeof TABS)[number]

const searchSchema = z.object({
  tab: z.enum(TABS).optional(),
  /** Opens the roster filtered, as a teammate search result does. */
  q: z.string().max(200).optional(),
})

export const Route = createFileRoute('/admin/settings/members')({
  head: adminPageHead('Members settings'),
  validateSearch: searchSchema,
  loader: async ({ context }) => {
    assertSettingsPageAccess(context.permissions, '/admin/settings/members')
    const { settings, queryClient, principal } = context
    // The Teams tab lists teams, a read gated on team.manage rather than the
    // page's member.view, so only a viewer who may read them is shown the tab.
    const canManageTeams = !!context.permissions?.includes(PERMISSIONS.TEAM_MANAGE)
    const canManageMembers = !!context.permissions?.includes(PERMISSIONS.MEMBER_MANAGE)
    const ensure = readBatch(queryClient)
    await Promise.all([
      ensure(settingsQueries.teamMembersAndInvitations()),
      canManageTeams ? ensure(settingsQueries.teams()) : undefined,
      // Every row's actions menu lists the custom roles (and the Roles tab
      // shows them), under the same member.view gate as the roster.
      ensure(settingsQueries.roles()),
    ])

    return {
      ...(await seedAdminAreas(context.personLocale, 'adminWorkspaceSettings', 'adminTeamDialogs')),
      settings,
      currentMember: principal as { id: PrincipalId; role: 'admin' | 'member'; userId: UserId },
      canManageTeams,
      canManageMembers,
    }
  },
  component: MembersPage,
})

function MembersPage() {
  const intl = useIntl()
  const { currentMember, canManageTeams, canManageMembers } = Route.useLoaderData()
  const { tab: requested = 'members', q } = Route.useSearch()
  const tab = requested === 'teams' && !canManageTeams ? 'members' : requested
  const navigate = Route.useNavigate()

  const setTab = (value: string) => {
    const next = value as MembersPageTab
    // Keep the default tab's URL clean (no ?tab=members).
    navigate({ search: { tab: next === 'members' ? undefined : next }, replace: true })
  }

  return (
    <SettingsPage
      page="/admin/settings/members"
      description={intl.formatMessage({
        id: 'admin.settings.workspace.members.whoHasAccessTo',
        defaultMessage: 'Who has access to your workspace.',
      })}
      width="wide"
    >
      <Tabs value={tab} onValueChange={setTab} variant="line" className="space-y-6">
        <TabsList>
          <TabsTrigger value="members">
            {intl.formatMessage({
              id: 'admin.settings.workspace.members.members',
              defaultMessage: 'Members',
            })}
          </TabsTrigger>
          {canManageTeams && (
            <TabsTrigger value="teams">
              {intl.formatMessage({
                id: 'admin.settings.workspace.members.teams',
                defaultMessage: 'Teams',
              })}
            </TabsTrigger>
          )}
          <TabsTrigger value="roles">
            {intl.formatMessage({
              id: 'admin.settings.workspace.members.roles',
              defaultMessage: 'Roles',
            })}
          </TabsTrigger>
        </TabsList>
        <TabsContent value="members">
          <MembersTab
            currentMember={currentMember}
            canManageMembers={canManageMembers}
            initialSearch={q}
          />
        </TabsContent>
        {canManageTeams && (
          <TabsContent value="teams">
            <TeamsTab />
          </TabsContent>
        )}
        <TabsContent value="roles">
          <RolesTab />
        </TabsContent>
      </Tabs>
    </SettingsPage>
  )
}
