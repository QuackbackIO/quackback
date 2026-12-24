import { useQuery } from '@tanstack/react-query'
import { FormattedMessage, useIntl } from 'react-intl'
import { ROLE_PRESET_LABELS } from '@/components/admin/settings/security/identity-providers/role-outcome'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { settingsQueries } from '@/lib/client/queries/settings'
import { usePermissions } from '@/lib/client/hooks/use-root-context'
import { PERMISSIONS, SYSTEM_ROLES } from '@/lib/shared/permissions'
import { canGrantPreset } from '@/lib/shared/team-presets'
import type { RoleChoice } from '@/components/admin/settings/team/add-people'

/** System roles whose holders sit on the admin tier. */
const ADMIN_TIER_KEYS: ReadonlySet<string> = new Set([SYSTEM_ROLES.OWNER, SYSTEM_ROLES.ADMIN])

/**
 * The role picked in a team role select: 'member', 'admin', or a role's id.
 * Resolves it to what the server takes plus its display name. `held` is the
 * role the person holds now, which the list may not otherwise carry.
 */
export function useRoleChoice(value: string, held?: RoleChoice): RoleChoice {
  const intl = useIntl()
  const { data } = useQuery(settingsQueries.roles())
  if (held && value === roleValueOf(held)) return held
  if (value === 'admin')
    return { role: 'admin', label: intl.formatMessage(ROLE_PRESET_LABELS.admin) }
  if (value === 'member')
    return { role: 'member', label: intl.formatMessage(ROLE_PRESET_LABELS.member) }
  const found = (data?.roles ?? []).find((r) => r.id === value)
  const tier = found?.isSystem && ADMIN_TIER_KEYS.has(found.key) ? 'admin' : 'member'
  return {
    role: tier,
    roleId: value,
    label: found?.name ?? intl.formatMessage(ROLE_PRESET_LABELS.member),
  }
}

// Both forms and the row menu must guard submission as well as the option.
export function useCanGrantRole(canGrantAdmin: boolean) {
  const held = usePermissions()
  const { data } = useQuery(settingsQueries.roles())
  return (value: string) => {
    if (value === 'admin' || value === 'member') return canGrantPreset(value, held, canGrantAdmin)
    if (!held.has(PERMISSIONS.MEMBER_MANAGE)) return false
    const role = data?.roles.find((r) => r.id === value)
    if (!role || (role.isSystem && ADMIN_TIER_KEYS.has(role.key) && !canGrantAdmin)) return false
    return role.permissionKeys.every((key) => held.has(key))
  }
}

/** The select's value for a role the person holds. */
export function roleValueOf(role: { role: 'admin' | 'member'; roleId?: string | null }): string {
  return role.roleId ?? role.role
}

/**
 * Presets (Member, Admin, and Support lead when the workspace has it) then any
 * custom roles. Admin-tier roles are offered only to someone who can grant
 * them; the server refuses them otherwise anyway. A role the person already
 * holds that is neither (another system role, such as Contributor) is listed
 * in its group so the select opens on it.
 */
export function RoleSelect({
  id,
  value,
  onValueChange,
  canGrant,
  invalid,
  held,
}: {
  id: string
  value: string
  onValueChange: (value: string) => void
  canGrant: (value: string) => boolean
  invalid?: boolean
  held?: RoleChoice
}) {
  const intl = useIntl()
  const { data } = useQuery(settingsQueries.roles())
  const customRoles = (data?.roles ?? []).filter((r) => !r.isSystem)
  const supportLead = (data?.roles ?? []).find(
    (r) => r.isSystem && r.key === SYSTEM_ROLES.SUPPORT_LEAD
  )
  const heldId = held?.roleId
  const heldExtra =
    heldId && heldId !== supportLead?.id && !customRoles.some((r) => r.id === heldId) ? (
      <SelectItem value={heldId} disabled={!canGrant(heldId)}>
        {data?.roles.find((r) => r.id === heldId)?.name ?? held.label}
      </SelectItem>
    ) : null
  return (
    <Select value={value} onValueChange={(v: string) => onValueChange(v)}>
      <SelectTrigger
        id={id}
        className="w-full focus:border-muted-foreground sm:w-[330px]"
        aria-invalid={invalid || undefined}
      >
        <SelectValue
          placeholder={intl.formatMessage({
            id: 'admin.settings.workspace.roleSelect.chooseARole',
            defaultMessage: 'Choose a role',
          })}
        />
      </SelectTrigger>
      <SelectContent>
        <SelectGroup>
          <SelectLabel>
            {intl.formatMessage({
              id: 'admin.settings.workspace.roleSelect.presets',
              defaultMessage: 'Presets',
            })}
          </SelectLabel>
          <SelectItem value="member" disabled={!canGrant('member')}>
            {intl.formatMessage({
              id: 'admin.settings.workspace.roleSelect.memberCanViewAnd',
              defaultMessage: 'Member - Can view and create feedback',
            })}
          </SelectItem>
          <SelectItem value="admin" disabled={!canGrant('admin')}>
            {intl.formatMessage({
              id: 'admin.settings.workspace.roleSelect.adminCanManageSettings',
              defaultMessage: 'Admin - Can manage settings and members',
            })}
          </SelectItem>
          {supportLead && (
            <SelectItem value={supportLead.id} disabled={!canGrant(supportLead.id)}>
              {intl.formatMessage({
                id: 'team.roleSelect.supportLead',
                defaultMessage:
                  'Support lead - Can also set up routing, workflows, SLAs and channels',
              })}
            </SelectItem>
          )}
          {heldExtra}
        </SelectGroup>
        {customRoles.length > 0 && (
          <SelectGroup>
            <SelectLabel>
              {intl.formatMessage({
                id: 'admin.settings.workspace.roleSelect.custom',
                defaultMessage: 'Custom',
              })}
            </SelectLabel>
            {customRoles.map((r) => (
              <SelectItem key={r.id} value={r.id} disabled={!canGrant(r.id)}>
                <span dir="auto">{r.name}</span>
              </SelectItem>
            ))}
          </SelectGroup>
        )}
      </SelectContent>
    </Select>
  )
}

/** The one-line consequence under the select, and a refused grant from the server. */
export function RoleNotes({ role, refused }: { role: RoleChoice; refused: boolean }) {
  if (refused) {
    return (
      <p role="alert" className="text-xs text-destructive">
        <FormattedMessage
          id="admin.settings.workspace.roleSelect.youCanOnlyGive"
          defaultMessage="You can only give a role with no more access than your own. Choose another role."
        />
      </p>
    )
  }
  if (role.role === 'admin') {
    return (
      <p className="text-xs text-warning">
        <FormattedMessage
          id="admin.settings.workspace.roleSelect.adminsCanChangeSettings"
          defaultMessage="Admins can change settings, billing, members and sign-in."
        />
      </p>
    )
  }
  return null
}
