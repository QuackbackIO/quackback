import { useIntl, type MessageDescriptor } from 'react-intl'
import { useState } from 'react'
import { useSuspenseQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { UserGroupIcon } from '@heroicons/react/24/solid'
import { settingsQueries } from '@/lib/client/queries/settings'
import { deleteTeamFn, type TeamDTO } from '@/lib/server/functions/teams'
import { SettingsCard } from '@/components/admin/settings/settings-card'
import { SettingsList, SettingsListRow } from '@/components/admin/settings/settings-list'
import { NewButton } from '@/components/shared/new-button'
import { EmptyState } from '@/components/shared/empty-state'
import { ConfirmDialog } from '@/components/shared/confirm-dialog'
import { TeamDialog } from '@/components/admin/settings/teams/team-dialog'
import type { FeatureFlags } from '@/lib/shared/types'
import { useWorkspaceSettings } from '@/lib/client/hooks/use-root-context'
import { toastError } from '@/lib/client/error-notice'

const METHOD_LABELS: Record<string, MessageDescriptor> = {
  manual: { id: 'admin.settings.workspace.teamsTab.methodManual', defaultMessage: 'Manual' },
  round_robin: {
    id: 'admin.settings.workspace.teamsTab.methodRoundRobin',
    defaultMessage: 'Round robin',
  },
  balanced: { id: 'admin.settings.workspace.teamsTab.methodBalanced', defaultMessage: 'Balanced' },
}

/** Named teammate groups (the Teams tab of Members & Teams). Teams are the
 *  workspace org-unit; the assignment method is the support facet and only
 *  shows when the support inbox is enabled. */
export function TeamsTab() {
  const intl = useIntl()
  const queryClient = useQueryClient()
  const settings = useWorkspaceSettings()
  const flags = settings?.featureFlags as FeatureFlags | undefined
  const showAssignmentMethod = !!flags?.supportInbox

  const teamsQuery = useSuspenseQuery(settingsQueries.teams())
  const teams = teamsQuery.data

  const [dialogOpen, setDialogOpen] = useState(false)
  const [editing, setEditing] = useState<TeamDTO | undefined>(undefined)
  const [deleting, setDeleting] = useState<TeamDTO | null>(null)
  const [deletePending, setDeletePending] = useState(false)

  const openCreate = () => {
    setEditing(undefined)
    setDialogOpen(true)
  }
  const openEdit = (team: TeamDTO) => {
    setEditing(team)
    setDialogOpen(true)
  }

  const handleDelete = async () => {
    if (!deleting) return
    setDeletePending(true)
    try {
      await deleteTeamFn({ data: { id: deleting.id } })
      await queryClient.invalidateQueries({ queryKey: ['settings', 'teams'] })
      toast.success(
        intl.formatMessage({
          id: 'admin.settings.workspace.teamsTab.teamDeleted',
          defaultMessage: 'Team deleted',
        })
      )
      setDeleting(null)
    } catch (err) {
      toastError(
        err,
        intl.formatMessage({
          id: 'admin.settings.workspace.teamsTab.deleteFailed',
          defaultMessage: 'Failed to delete team',
        })
      )
    } finally {
      setDeletePending(false)
    }
  }

  return (
    <div className="space-y-6">
      <SettingsCard
        title={intl.formatMessage({
          id: 'admin.settings.workspace.teamsTab.teams',
          defaultMessage: 'Teams',
        })}
        description={intl.formatMessage({
          id: 'admin.settings.workspace.teamsTab.groupTeammatesIntoNamed',
          defaultMessage: 'Group teammates into named teams.',
        })}
        action={
          teams.length > 0 ? (
            <NewButton noun="team" onClick={openCreate}>
              {intl.formatMessage({
                id: 'admin.settings.workspace.teamDialog.newTeam',
                defaultMessage: 'New team',
              })}
            </NewButton>
          ) : undefined
        }
        flush
      >
        {teams.length === 0 ? (
          <EmptyState
            size="compact"
            icon={UserGroupIcon}
            title={intl.formatMessage({
              id: 'admin.settings.workspace.teamsTab.noTeamsYet',
              defaultMessage: 'No teams yet',
            })}
            description={intl.formatMessage({
              id: 'admin.settings.workspace.teamsTab.groupTeammatesSoWork',
              defaultMessage: 'Group teammates so work can be assigned to a team.',
            })}
            action={
              <NewButton noun="team" onClick={openCreate}>
                {intl.formatMessage({
                  id: 'admin.settings.workspace.teamDialog.newTeam',
                  defaultMessage: 'New team',
                })}
              </NewButton>
            }
          />
        ) : (
          <SettingsList>
            {teams.map((team) => (
              <SettingsListRow
                key={team.id}
                leading={
                  <div
                    className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted text-base"
                    style={{ backgroundColor: team.color ? `${team.color}22` : undefined }}
                  >
                    {team.icon || <UserGroupIcon className="size-4 text-muted-foreground" />}
                  </div>
                }
                // Team names and descriptions are written by the workspace.
                title={<span dir="auto">{team.name}</span>}
                actionsLabel={team.name}
                meta={
                  <>
                    {[
                      intl.formatMessage(
                        {
                          id: 'admin.settings.workspace.teamsTab.memberCount',
                          defaultMessage: '{count, plural, one {# member} other {# members}}',
                        },
                        { count: team.memberCount }
                      ),
                      showAssignmentMethod
                        ? METHOD_LABELS[team.assignmentMethod]
                          ? intl.formatMessage(METHOD_LABELS[team.assignmentMethod]!)
                          : team.assignmentMethod
                        : null,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                    {team.description ? (
                      <>
                        {' · '}
                        <span dir="auto">{team.description}</span>
                      </>
                    ) : null}
                  </>
                }
                actions={[
                  {
                    label: intl.formatMessage({
                      id: 'admin.settings.workspace.teamsTab.edit',
                      defaultMessage: 'Edit',
                    }),
                    onSelect: () => openEdit(team),
                  },
                  {
                    label: intl.formatMessage({
                      id: 'admin.settings.workspace.teamsTab.delete',
                      defaultMessage: 'Delete',
                    }),
                    destructive: true,
                    disabled: team.isDefault,
                    hint: team.isDefault
                      ? intl.formatMessage({
                          id: 'admin.settings.workspace.teamsTab.defaultTeam',
                          defaultMessage: 'The default team cannot be deleted',
                        })
                      : undefined,
                    onSelect: () => setDeleting(team),
                  },
                ]}
              />
            ))}
          </SettingsList>
        )}
      </SettingsCard>

      <TeamDialog
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        team={editing}
        showAssignmentMethod={showAssignmentMethod}
      />

      <ConfirmDialog
        open={!!deleting}
        onOpenChange={(o) => !o && setDeleting(null)}
        title={intl.formatMessage({
          id: 'admin.settings.workspace.teamsTab.deleteTeam',
          defaultMessage: 'Delete team?',
        })}
        description={
          deleting
            ? intl.formatMessage(
                {
                  id: 'admin.settings.workspace.teamsTab.deleteDescription',
                  defaultMessage:
                    'Delete "{name}"? Conversations assigned to it will become team-unassigned.',
                },
                { name: deleting.name }
              )
            : ''
        }
        variant="destructive"
        confirmLabel={intl.formatMessage({
          id: 'admin.settings.workspace.teamsTab.deleteTeam2',
          defaultMessage: 'Delete team',
        })}
        isPending={deletePending}
        onConfirm={handleDelete}
      />
    </div>
  )
}
