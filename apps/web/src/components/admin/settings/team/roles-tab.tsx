import { FormattedMessage, useIntl } from 'react-intl'
import { useSuspenseQuery } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { useHasPermission } from '@/lib/client/hooks/use-root-context'
import { settingsQueries } from '@/lib/client/queries/settings'
import { listRolesFn } from '@/lib/server/functions/roles'
import { SettingsCard } from '@/components/admin/settings/settings-card'
import { SettingsList, SettingsListRow } from '@/components/admin/settings/settings-list'
import { NewButton } from '@/components/shared/new-button'
import { cn } from '@/lib/shared/utils'
import { CUSTOM_ROLE_NOTICE } from './role-ui'

type RolesPayload = Awaited<ReturnType<typeof listRolesFn>>
type RoleWithMeta = RolesPayload['roles'][number]

/**
 * Roles tab: a list over the roles table. Every row is a link to the role's
 * detail page: custom roles open the editor, presets (and any role for a
 * viewer without role.manage) open read-only. Creating and duplicating both
 * route to /roles/new. Write affordances gate on role.manage (render-only; the
 * server enforces).
 */
export function RolesTab() {
  const intl = useIntl()
  const { data } = useSuspenseQuery(settingsQueries.roles())
  const { roles, maxCustomRoles, customRolesLocked, planName } = data
  const canManage = useHasPermission(PERMISSIONS.ROLE_MANAGE)
  const navigate = useNavigate()

  const customCount = roles.filter((r) => !r.isSystem).length
  const capReached = maxCustomRoles != null && customCount >= maxCustomRoles

  return (
    <SettingsCard
      title={intl.formatMessage({
        id: 'admin.settings.workspace.rolesTab.roles',
        defaultMessage: 'Roles',
      })}
      description={intl.formatMessage({
        id: 'admin.settings.workspace.rolesTab.builtInRolesAre',
        defaultMessage: 'Built-in roles are read-only. Duplicate one to customize it.',
      })}
      action={
        canManage ? (
          <NewButton
            noun="role"
            disabled={capReached}
            onClick={() => navigate({ to: '/admin/settings/members/roles/new' })}
          >
            {intl.formatMessage({
              id: 'admin.settings.workspace.rolesTab.newRole',
              defaultMessage: 'New role',
            })}
          </NewButton>
        ) : undefined
      }
      flush
    >
      {maxCustomRoles != null && (
        <div className="px-4 pt-4 sm:px-6">
          <div className={cn('rounded-lg border px-3.5 py-2.5 text-[13px]', CUSTOM_ROLE_NOTICE)}>
            <FormattedMessage
              id="admin.settings.workspace.rolesTab.customRolesUsed"
              defaultMessage={
                '<b>{count} of {max}</b> {max, plural, one {custom role} other {custom roles}} used.'
              }
              values={{
                count: customCount,
                max: maxCustomRoles,
                b: (chunks: ReactNode) => <strong>{chunks}</strong>,
              }}
            />
            {customRolesLocked
              ? ' ' +
                (planName
                  ? intl.formatMessage(
                      {
                        id: 'admin.settings.workspace.rolesTab.lockedOnPlan',
                        defaultMessage:
                          'Custom roles are locked on the {plan} plan. People on them keep their access.',
                      },
                      { plan: planName }
                    )
                  : intl.formatMessage({
                      id: 'admin.settings.workspace.rolesTab.locked',
                      defaultMessage: 'Custom roles are locked. People on them keep their access.',
                    }))
              : capReached &&
                ' ' +
                  intl.formatMessage({
                    id: 'admin.settings.workspace.rolesTab.atLimit',
                    defaultMessage: 'Your plan is at its custom-role limit.',
                  })}
          </div>
        </div>
      )}

      <SettingsList>
        {roles.map((role) => (
          <RoleRow key={role.id} role={role} />
        ))}
      </SettingsList>
    </SettingsCard>
  )
}

function RoleRow({ role }: { role: RoleWithMeta }) {
  const intl = useIntl()
  const counts = [
    intl.formatMessage(
      {
        id: 'admin.settings.workspace.rolesTab.permissionCount',
        defaultMessage: '{count} permissions',
      },
      { count: role.permissionKeys.length }
    ),
    !role.isSystem &&
      intl.formatMessage(
        {
          id: 'admin.settings.workspace.rolesTab.memberCount',
          defaultMessage: '{count, plural, one {# member} other {# members}}',
        },
        { count: role.memberCount }
      ),
    role.newPermissionKeys.length > 0 &&
      intl.formatMessage(
        { id: 'admin.settings.workspace.rolesTab.newCount', defaultMessage: '{count} new' },
        { count: role.newPermissionKeys.length }
      ),
  ]
    .filter(Boolean)
    .join(' · ')
  // Role names and descriptions are written by the workspace.
  const description = role.description?.trim()
  return (
    <SettingsListRow
      to="/admin/settings/members/roles/$roleId"
      params={{ roleId: role.id }}
      title={<span dir="auto">{role.name}</span>}
      actionsLabel={role.name}
      meta={
        <>
          {description ? (
            <>
              <span dir="auto">{description}</span>
              {' · '}
            </>
          ) : null}
          {counts}
        </>
      }
    />
  )
}
