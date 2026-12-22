// @vitest-environment happy-dom
/**
 * The Members tab opens the Add people dialog from its "Add people" button,
 * letting only an admin grant Admin.
 */
import { renderInEnglish } from '@/test/english-intl'
import { SYSTEM_ROLE_PERMISSIONS } from '@/lib/shared/permissions'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, screen } from '@testing-library/react'

const teamData = {
  members: [
    {
      id: 'principal_admin',
      userId: 'user_admin',
      userName: 'Ada Admin',
      userEmail: 'ada@example.com',
      role: 'admin',
      assignedRole: null,
      lastSignInAt: null,
    },
  ],
  avatarMap: {},
  formattedInvitations: [],
  seatUsage: { used: 1, limit: 5 },
}

vi.mock('@tanstack/react-query', () => ({
  useSuspenseQuery: () => ({ data: teamData }),
  useQueryClient: () => ({}),
}))
vi.mock('@/lib/client/queries/settings', () => ({
  settingsQueries: { teamMembersAndInvitations: () => ({}) },
}))
const permissionState = vi.hoisted(() => ({ preset: 'owner' as 'owner' | 'admin' }))
vi.mock('@/lib/client/hooks/use-root-context', () => ({
  usePermissions: () => new Set(SYSTEM_ROLE_PERMISSIONS[permissionState.preset]),
  useSessionContext: () => ({ user: { email: 'ada@example.com' } }),
  useWorkspaceSettings: () => ({ name: 'Acme' }),
}))
vi.mock('@/components/admin/settings/team/add-people-dialog', () => ({
  AddPeopleDialog: (props: { open: boolean; canGrantAdmin: boolean; workspaceName?: string }) =>
    props.open ? (
      <div role="dialog" data-can-grant-admin={String(props.canGrantAdmin)}>
        Add people to {props.workspaceName}
      </div>
    ) : null,
}))
vi.mock('@/components/admin/settings/team/cloud-ownership-actions', () => ({
  CloudOwnershipActions: () => null,
}))
vi.mock('@/components/admin/settings/team/member-actions', () => ({ MemberActions: () => null }))

import { MembersTab } from '../members-tab'

afterEach(() => {
  cleanup()
  permissionState.preset = 'owner'
})

describe('MembersTab add people', () => {
  it.each([
    ['admin', 'owner', 'true'],
    ['admin', 'admin', 'false'],
    ['member', 'owner', 'false'],
  ] as const)(
    'opens the dialog for %s with %s permissions, may grant Admin %s',
    async (role, preset, canGrant) => {
      permissionState.preset = preset
      renderInEnglish(
        <MembersTab
          currentMember={{ id: 'principal_admin' as never, role, userId: 'user_admin' as never }}
          canManageMembers
        />
      )
      expect(screen.queryByRole('dialog')).toBeNull()
      expect(screen.queryByRole('button', { name: /invite member/i })).toBeNull()
      // The seat count sits next to the button.
      expect(screen.getByText('1 of 5 seats')).toBeInTheDocument()
      fireEvent.click(screen.getAllByRole('button', { name: 'Add people' })[0])
      const dialog = await screen.findByRole('dialog')
      expect(dialog).toHaveAttribute('data-can-grant-admin', canGrant)
      expect(dialog).toHaveTextContent('Add people to Acme')
    }
  )

  it('offers no Add people to someone who cannot manage members', () => {
    renderInEnglish(
      <MembersTab
        currentMember={{
          id: 'principal_admin' as never,
          role: 'member',
          userId: 'user_admin' as never,
        }}
        canManageMembers={false}
      />
    )
    expect(screen.queryByRole('button', { name: 'Add people' })).toBeNull()
  })

  it('says what a teammate is for while the owner is on their own', async () => {
    renderInEnglish(
      <MembersTab
        currentMember={{
          id: 'principal_admin' as never,
          role: 'admin',
          userId: 'user_admin' as never,
        }}
        canManageMembers
      />
    )
    expect(screen.getByText(/It’s just you so far/)).toBeInTheDocument()
    fireEvent.click(screen.getAllByRole('button', { name: 'Add people' }).at(-1)!)
    expect(await screen.findByRole('dialog')).toHaveTextContent('Add people to Acme')
  })

  it('says nothing of it once someone else is on the team, or to someone who cannot invite', () => {
    const solo = teamData.members
    teamData.members = [
      ...solo,
      {
        ...solo[0],
        id: 'principal_bo',
        userId: 'user_bo',
        userName: 'Bo',
        userEmail: 'bo@example.com',
        role: 'member',
      },
    ]
    renderInEnglish(
      <MembersTab
        currentMember={{
          id: 'principal_admin' as never,
          role: 'admin',
          userId: 'user_admin' as never,
        }}
        canManageMembers
      />
    )
    expect(screen.queryByText(/It’s just you so far/)).toBeNull()
    cleanup()
    teamData.members = solo

    renderInEnglish(
      <MembersTab
        currentMember={{
          id: 'principal_admin' as never,
          role: 'member',
          userId: 'user_admin' as never,
        }}
        canManageMembers={false}
      />
    )
    expect(screen.queryByText(/It’s just you so far/)).toBeNull()
  })
})
