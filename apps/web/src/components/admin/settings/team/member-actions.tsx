'use client'

import { FormattedMessage, useIntl } from 'react-intl'
import { useState, type ReactNode } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import {
  CheckIcon,
  EllipsisHorizontalIcon,
  ShieldCheckIcon,
  ShieldExclamationIcon,
  UserIcon,
  UserMinusIcon,
  ArrowRightOnRectangleIcon,
} from '@heroicons/react/24/solid'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { ConfirmDialog } from '@/components/shared/confirm-dialog'
import {
  updateMemberRoleFn,
  removeTeamMemberFn,
  forceSignOutUserFn,
  fetchOpenWorkOwnedByFn,
} from '@/lib/server/functions/admin'
import { adminResetTwoFactorFn } from '@/lib/server/functions/admin-reset-two-factor'
import { settingsQueries } from '@/lib/client/queries/settings'
import { ROLE_PRESET_LABELS } from '@/components/admin/settings/security/identity-providers/role-outcome'
import { toastError } from '@/lib/client/error-notice'
import { usePermission } from '@/lib/client/hooks/use-permission'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { roleValueOf, useCanGrantRole, RoleNotes } from './role-select'

interface MemberActionsProps {
  principalId: string
  userId: string | null
  memberName: string
  memberRole: 'admin' | 'member'
  /** Resolved workspace assignment, when it differs from the legacy mapping. */
  assignedRoleId?: string | null
  isLastAdmin: boolean
  /** The viewer is an admin: only an admin grants Admin (role.grants.ts). */
  canGrantAdmin: boolean
}

/** The role choice staged in the confirm dialog. */
interface RoleChoice {
  role: 'admin' | 'member'
  roleId?: string
  label: string
}

export function MemberActions({
  principalId,
  userId,
  memberName,
  memberRole,
  assignedRoleId,
  isLastAdmin,
  canGrantAdmin,
}: MemberActionsProps) {
  const intl = useIntl()
  const queryClient = useQueryClient()
  const [isLoading, setIsLoading] = useState(false)
  const [pendingRole, setPendingRole] = useState<RoleChoice | null>(null)
  const [removeDialogOpen, setRemoveDialogOpen] = useState(false)
  const [resetTfaDialogOpen, setResetTfaDialogOpen] = useState(false)
  const [forceSignOutDialogOpen, setForceSignOutDialogOpen] = useState(false)

  // Custom roles for the role section. Cached alongside the roles tab query.
  const { data: rolesData } = useQuery(settingsQueries.roles())
  // The open work they own, read when the Remove dialog opens.
  const { data: openWork } = useQuery({
    queryKey: ['settings', 'team', 'open-work', principalId],
    queryFn: () => fetchOpenWorkOwnedByFn({ data: { principalId } }),
    enabled: removeDialogOpen,
  })
  const openWorkCount = openWork?.count ?? 0
  const customRoles = (rolesData?.roles ?? []).filter((r) => !r.isSystem)

  const canChangeRole = !(memberRole === 'admin' && isLastAdmin)
  const canRemove = !(memberRole === 'admin' && isLastAdmin)
  // Two-factor reset and signing out everywhere are auth.manage actions.
  const canManageAuth = usePermission(PERMISSIONS.AUTH_MANAGE)

  const canGrant = useCanGrantRole(canGrantAdmin)
  const pendingAllowed = pendingRole !== null && canChangeRole && canGrant(roleValueOf(pendingRole))

  const handleRoleChange = async () => {
    if (!pendingRole || !pendingAllowed) return
    setIsLoading(true)
    try {
      await updateMemberRoleFn({
        data: { principalId, role: pendingRole.role, roleId: pendingRole.roleId },
      })
      await queryClient.invalidateQueries({ queryKey: ['settings', 'team'] })
      await queryClient.invalidateQueries({ queryKey: ['settings', 'roles'] })
    } catch (error) {
      toastError(
        error,
        intl.formatMessage({
          id: 'admin.settings.workspace.memberActions.roleFailed',
          defaultMessage: "Couldn't update role. Try again.",
        })
      )
    } finally {
      setIsLoading(false)
      setPendingRole(null)
    }
  }

  const handleRemove = async () => {
    setIsLoading(true)
    try {
      await removeTeamMemberFn({ data: { principalId } })
      await queryClient.invalidateQueries({ queryKey: ['settings', 'team'] })
    } catch (error) {
      toastError(
        error,
        intl.formatMessage({
          id: 'admin.settings.workspace.memberActions.removeFailed',
          defaultMessage: "Couldn't remove teammate. Try again.",
        })
      )
    } finally {
      setIsLoading(false)
      setRemoveDialogOpen(false)
    }
  }

  const handleResetTfa = async () => {
    if (!userId) return
    setIsLoading(true)
    try {
      await adminResetTwoFactorFn({ data: { userId } })
      await queryClient.invalidateQueries({ queryKey: ['settings', 'team'] })
    } catch (error) {
      toastError(
        error,
        intl.formatMessage({
          id: 'admin.settings.workspace.memberActions.resetFailed',
          defaultMessage: "Couldn't reset two-factor authentication.",
        })
      )
    } finally {
      setIsLoading(false)
      setResetTfaDialogOpen(false)
    }
  }

  const handleForceSignOut = async () => {
    if (!userId) return
    setIsLoading(true)
    try {
      const result = await forceSignOutUserFn({ data: { userId } })
      toast.success(
        result.revokeCount
          ? intl.formatMessage(
              {
                id: 'admin.settings.workspace.memberActions.signedOut',
                defaultMessage:
                  'Signed {name} out of {count, plural, one {# session} other {# sessions}}.',
              },
              { name: memberName, count: result.revokeCount }
            )
          : intl.formatMessage(
              {
                id: 'admin.settings.workspace.memberActions.noSessions',
                defaultMessage: '{name} had no active sessions.',
              },
              { name: memberName }
            )
      )
      await queryClient.invalidateQueries({ queryKey: ['settings', 'team'] })
    } catch (error) {
      toastError(
        error,
        intl.formatMessage({
          id: 'admin.settings.workspace.memberActions.signOutFailed',
          defaultMessage: 'Failed to sign user out',
        })
      )
    } finally {
      setIsLoading(false)
      setForceSignOutDialogOpen(false)
    }
  }

  const holdsCustom = customRoles.some((r) => r.id === assignedRoleId)
  const isCurrent = (choice: { role: 'admin' | 'member'; roleId?: string }) =>
    choice.roleId ? assignedRoleId === choice.roleId : memberRole === choice.role && !holdsCustom

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={intl.formatMessage(
              {
                id: 'admin.settings.workspace.memberActions.actionsFor',
                defaultMessage: 'Actions for {name}',
              },
              { name: memberName }
            )}
            className="size-7 text-muted-foreground"
          >
            <EllipsisHorizontalIcon className="size-4" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuLabel>
            <FormattedMessage
              id="admin.settings.workspace.memberActions.changeRole"
              defaultMessage="Change role"
            />
          </DropdownMenuLabel>
          {canGrantAdmin && (
            <DropdownMenuItem
              className="gap-2"
              disabled={!canChangeRole || !canGrant('admin') || isCurrent({ role: 'admin' })}
              onClick={() =>
                setPendingRole({
                  role: 'admin',
                  label: intl.formatMessage(ROLE_PRESET_LABELS.admin),
                })
              }
            >
              <ShieldCheckIcon className="h-4 w-4" />
              {intl.formatMessage(ROLE_PRESET_LABELS.admin)}
              {isCurrent({ role: 'admin' }) && <CheckIcon className="ms-auto h-3.5 w-3.5" />}
            </DropdownMenuItem>
          )}
          <DropdownMenuItem
            className="gap-2"
            disabled={!canChangeRole || !canGrant('member') || isCurrent({ role: 'member' })}
            onClick={() =>
              setPendingRole({
                role: 'member',
                label: intl.formatMessage(ROLE_PRESET_LABELS.member),
              })
            }
          >
            <UserIcon className="h-4 w-4" />
            {intl.formatMessage(ROLE_PRESET_LABELS.member)}
            {isCurrent({ role: 'member' }) && <CheckIcon className="ms-auto h-3.5 w-3.5" />}
          </DropdownMenuItem>
          {customRoles.length > 0 && (
            <>
              <DropdownMenuLabel className="text-muted-foreground">
                <FormattedMessage
                  id="admin.settings.workspace.memberActions.custom"
                  defaultMessage="Custom"
                />
              </DropdownMenuLabel>
              {customRoles.map((r) => (
                <DropdownMenuItem
                  key={r.id}
                  disabled={
                    !canChangeRole || !canGrant(r.id) || isCurrent({ role: 'member', roleId: r.id })
                  }
                  onClick={() => setPendingRole({ role: 'member', roleId: r.id, label: r.name })}
                >
                  <span dir="auto">{r.name}</span>
                  {isCurrent({ role: 'member', roleId: r.id }) && (
                    <CheckIcon className="ms-auto h-3.5 w-3.5" />
                  )}
                </DropdownMenuItem>
              ))}
            </>
          )}
          <DropdownMenuSeparator />
          {userId && canManageAuth ? (
            <DropdownMenuItem onClick={() => setResetTfaDialogOpen(true)} className="gap-2">
              <ShieldExclamationIcon className="h-4 w-4" />
              <FormattedMessage
                id="admin.settings.workspace.memberActions.resetTwoFactor"
                defaultMessage="Reset two-factor"
              />
            </DropdownMenuItem>
          ) : null}
          {userId && canManageAuth ? (
            <DropdownMenuItem onClick={() => setForceSignOutDialogOpen(true)} className="gap-2">
              <ArrowRightOnRectangleIcon className="h-4 w-4" />
              <FormattedMessage
                id="admin.settings.workspace.memberActions.signOutEverywhere"
                defaultMessage="Sign out everywhere"
              />
            </DropdownMenuItem>
          ) : null}
          <DropdownMenuSeparator />
          <DropdownMenuItem
            onClick={() => setRemoveDialogOpen(true)}
            disabled={!canRemove}
            variant="destructive"
            className="gap-2"
          >
            <UserMinusIcon className="h-4 w-4" />
            <FormattedMessage
              id="admin.settings.workspace.memberActions.removeFromTeam"
              defaultMessage="Remove from team"
            />
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      <ConfirmDialog
        open={pendingRole != null}
        onOpenChange={(open) => !open && setPendingRole(null)}
        title={intl.formatMessage(
          {
            id: 'admin.settings.workspace.memberActions.changeRoleTitle',
            defaultMessage: 'Change role to {role}?',
          },
          { role: pendingRole?.label ?? '' }
        )}
        description={
          pendingRole && !pendingAllowed ? (
            <RoleNotes role={pendingRole} refused />
          ) : pendingRole?.role === 'admin' ? (
            <FormattedMessage
              id="admin.settings.workspace.memberActions.becomesAdmin"
              defaultMessage={
                '<b>{name}</b> will be able to manage team settings, members, and all workspace configurations.'
              }
              values={{
                name: memberName,
                b: (chunks: ReactNode) => <strong dir="auto">{chunks}</strong>,
              }}
            />
          ) : pendingRole?.roleId ? (
            <FormattedMessage
              id="admin.settings.workspace.memberActions.holdsCustomRole"
              defaultMessage={
                '<b>{name}</b> will hold the "{role}" role and exactly the permissions it grants.'
              }
              values={{
                name: memberName,
                role: pendingRole.label,
                b: (chunks: ReactNode) => <strong dir="auto">{chunks}</strong>,
              }}
            />
          ) : (
            <FormattedMessage
              id="admin.settings.workspace.memberActions.becomesMember"
              defaultMessage={
                '<b>{name}</b> will no longer be able to manage team settings or members.'
              }
              values={{
                name: memberName,
                b: (chunks: ReactNode) => <strong dir="auto">{chunks}</strong>,
              }}
            />
          )
        }
        confirmLabel={
          isLoading
            ? intl.formatMessage({
                id: 'admin.settings.workspace.memberActions.updating',
                defaultMessage: 'Updating…',
              })
            : intl.formatMessage(
                {
                  id: 'admin.settings.workspace.memberActions.changeTo',
                  defaultMessage: 'Change to {role}',
                },
                { role: pendingRole?.label ?? '' }
              )
        }
        isPending={isLoading}
        confirmDisabled={!pendingAllowed}
        onConfirm={handleRoleChange}
      />

      <ConfirmDialog
        open={removeDialogOpen}
        onOpenChange={setRemoveDialogOpen}
        title={intl.formatMessage({
          id: 'admin.settings.workspace.memberActions.removeTeamMember',
          defaultMessage: 'Remove team member?',
        })}
        description={
          <FormattedMessage
            id="admin.settings.workspace.memberActions.removeDescription"
            defaultMessage={
              '<b>{name}</b> will be removed from the team and converted to a portal user. They will lose access to the admin dashboard but can still interact with the feedback portal.'
            }
            values={{
              name: memberName,
              b: (chunks: ReactNode) => <strong dir="auto">{chunks}</strong>,
            }}
          />
        }
        warning={
          openWorkCount > 0
            ? {
                title: intl.formatMessage(
                  {
                    id: 'admin.settings.workspace.memberActions.removeOpenWork',
                    defaultMessage:
                      'Open conversations and tickets they own: {count}. These will show as unassigned.',
                  },
                  { count: openWorkCount }
                ),
              }
            : undefined
        }
        variant="destructive"
        confirmLabel={
          isLoading
            ? intl.formatMessage({
                id: 'admin.settings.workspace.memberActions.removing',
                defaultMessage: 'Removing…',
              })
            : intl.formatMessage({
                id: 'admin.settings.workspace.memberActions.removeFromTeam',
                defaultMessage: 'Remove from team',
              })
        }
        isPending={isLoading}
        onConfirm={handleRemove}
      />

      <ConfirmDialog
        open={resetTfaDialogOpen}
        onOpenChange={setResetTfaDialogOpen}
        title={intl.formatMessage({
          id: 'admin.settings.workspace.memberActions.resetTwoFactorAuthentication',
          defaultMessage: 'Reset two-factor authentication?',
        })}
        description={
          <FormattedMessage
            id="admin.settings.workspace.memberActions.resetDescription"
            defaultMessage={
              "<b>{name}</b>'s two-factor enrollment will be cleared and any trusted devices revoked. They'll be able to sign in with just their password until they re-enroll. Use this only when they've lost their authenticator and backup codes."
            }
            values={{
              name: memberName,
              b: (chunks: ReactNode) => <strong dir="auto">{chunks}</strong>,
            }}
          />
        }
        variant="destructive"
        confirmLabel={
          isLoading
            ? intl.formatMessage({
                id: 'admin.settings.workspace.memberActions.resetting',
                defaultMessage: 'Resetting…',
              })
            : intl.formatMessage({
                id: 'admin.settings.workspace.memberActions.resetTwoFactor',
                defaultMessage: 'Reset two-factor',
              })
        }
        isPending={isLoading}
        onConfirm={handleResetTfa}
      />

      <ConfirmDialog
        open={forceSignOutDialogOpen}
        onOpenChange={setForceSignOutDialogOpen}
        title={intl.formatMessage({
          id: 'admin.settings.workspace.memberActions.signOutEverywhere2',
          defaultMessage: 'Sign out everywhere?',
        })}
        description={
          <FormattedMessage
            id="admin.settings.workspace.memberActions.signOutDescription"
            defaultMessage={
              "All active sessions for <b>{name}</b> will be revoked. They'll need to sign in again on every device. Use this when an account is compromised, a device is lost, or a team member is leaving."
            }
            values={{
              name: memberName,
              b: (chunks: ReactNode) => <strong dir="auto">{chunks}</strong>,
            }}
          />
        }
        variant="destructive"
        confirmLabel={
          isLoading
            ? intl.formatMessage({
                id: 'admin.settings.workspace.memberActions.signingOut',
                defaultMessage: 'Signing out…',
              })
            : intl.formatMessage({
                id: 'admin.settings.workspace.memberActions.signOutEverywhere',
                defaultMessage: 'Sign out everywhere',
              })
        }
        isPending={isLoading}
        onConfirm={handleForceSignOut}
      />
    </>
  )
}
