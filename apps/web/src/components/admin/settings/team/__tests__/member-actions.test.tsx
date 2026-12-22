// @vitest-environment happy-dom
import type { ReactNode } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { IntlProvider } from 'react-intl'
import { renderInEnglish } from '@/test/english-intl'
import { ALL_PERMISSIONS, PERMISSIONS } from '@/lib/shared/permissions'
import { MemberActions } from '../member-actions'

const fns = vi.hoisted(() => ({ updateMemberRoleFn: vi.fn() }))
let held = new Set(ALL_PERMISSIONS)
let confirm: (() => void) | undefined

vi.mock('@/lib/server/functions/admin', () => ({
  ...fns,
  removeTeamMemberFn: vi.fn(),
  forceSignOutUserFn: vi.fn(),
  fetchOpenWorkOwnedByFn: vi.fn(),
}))
vi.mock('@/lib/server/functions/admin-reset-two-factor', () => ({ adminResetTwoFactorFn: vi.fn() }))
vi.mock('@/lib/client/error-notice', () => ({ toastError: vi.fn() }))
vi.mock('@/lib/client/hooks/use-permission', () => ({ usePermission: () => false }))
vi.mock('@/lib/client/hooks/use-root-context', () => ({ usePermissions: () => held }))
vi.mock('@/lib/client/queries/settings', () => ({
  settingsQueries: {
    roles: () => ({
      queryKey: ['settings', 'roles'],
      queryFn: async () => ({
        roles: [
          { id: 'role_assistant', name: 'Assistant', isSystem: false, permissionKeys: [] },
          {
            id: 'role_editor',
            name: 'Editor',
            isSystem: false,
            permissionKeys: [PERMISSIONS.POST_EDIT],
          },
          {
            id: 'role_finance',
            name: 'Finance',
            isSystem: false,
            permissionKeys: [PERMISSIONS.BILLING_MANAGE],
          },
        ],
      }),
    }),
  },
}))
vi.mock('@/components/ui/dropdown-menu', () => {
  const Wrapper = ({ children }: { children: ReactNode }) => <>{children}</>
  return {
    DropdownMenu: Wrapper,
    DropdownMenuContent: Wrapper,
    DropdownMenuLabel: Wrapper,
    DropdownMenuTrigger: Wrapper,
    DropdownMenuSeparator: () => null,
    DropdownMenuItem: ({
      children,
      disabled,
      onClick,
    }: {
      children: ReactNode
      disabled?: boolean
      onClick?: () => void
    }) => (
      <button type="button" role="menuitem" disabled={disabled} onClick={onClick}>
        {children}
      </button>
    ),
  }
})
vi.mock('@/components/shared/confirm-dialog', () => ({
  ConfirmDialog: ({
    open,
    confirmDisabled,
    onConfirm,
    description,
  }: {
    open: boolean
    confirmDisabled?: boolean
    onConfirm: () => void
    description: ReactNode
  }) => {
    if (!open) return null
    confirm = onConfirm
    return (
      <div>
        {description}
        <button type="button" onClick={onConfirm} disabled={confirmDisabled}>
          Confirm
        </button>
      </div>
    )
  },
}))

function menu(client: QueryClient, admin = false) {
  return (
    <IntlProvider locale="en">
      <QueryClientProvider client={client}>
        <MemberActions
          principalId="principal_maya"
          userId={null}
          memberName="Maya"
          memberRole="member"
          assignedRoleId="role_assistant"
          isLastAdmin={false}
          canGrantAdmin={admin}
        />
      </QueryClientProvider>
    </IntlProvider>
  )
}

beforeEach(() => {
  held = new Set([PERMISSIONS.MEMBER_MANAGE, PERMISSIONS.POST_EDIT])
  fns.updateMemberRoleFn.mockResolvedValue(undefined)
})
afterEach(() => {
  cleanup()
  vi.clearAllMocks()
  confirm = undefined
})

it('disables Member and out-of-scope custom grants while saving an eligible role', async () => {
  renderInEnglish(menu(new QueryClient()))
  expect(await screen.findByRole('menuitem', { name: 'Finance' })).toBeDisabled()
  expect(screen.getByRole('menuitem', { name: 'Assistant' })).toBeDisabled()
  expect(screen.getByRole('menuitem', { name: 'Member' })).toBeDisabled()
  expect(screen.queryByRole('menuitem', { name: 'Admin' })).toBeNull()
  fireEvent.click(screen.getByRole('menuitem', { name: 'Editor' }))
  fireEvent.click(screen.getByRole('button', { name: 'Confirm' }))
  await waitFor(() =>
    expect(fns.updateMemberRoleFn).toHaveBeenCalledWith({
      data: { principalId: 'principal_maya', role: 'member', roleId: 'role_editor' },
    })
  )
})

it('requires every Owner permission even when Admin is offered', async () => {
  held = new Set(ALL_PERMISSIONS)
  held.delete(PERMISSIONS.BILLING_MANAGE)
  renderInEnglish(menu(new QueryClient(), true))
  await screen.findByRole('menuitem', { name: 'Editor' })
  expect(screen.getByRole('menuitem', { name: 'Admin' })).toBeDisabled()
  expect(screen.getByRole('menuitem', { name: 'Member' })).toBeEnabled()
})

it('rechecks the selected grant if access changes during confirmation', async () => {
  const client = new QueryClient()
  const rendered = renderInEnglish(menu(client))
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Editor' }))
  expect(screen.getByRole('button', { name: 'Confirm' })).toBeEnabled()
  held.delete(PERMISSIONS.POST_EDIT)
  rendered.rerender(menu(client))
  expect(screen.getByRole('button', { name: 'Confirm' })).toBeDisabled()
  expect(screen.getByRole('alert')).toHaveTextContent('You can only give a role')
  expect(confirm).toBeTypeOf('function')
  confirm!()
  expect(fns.updateMemberRoleFn).not.toHaveBeenCalled()
})
