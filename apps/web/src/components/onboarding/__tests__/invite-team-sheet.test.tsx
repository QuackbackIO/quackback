// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { IntlProvider } from 'react-intl'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { ALL_PERMISSIONS, PERMISSIONS } from '@/lib/shared/permissions'

let held = new Set(ALL_PERMISSIONS)
let tier = 'admin'
vi.mock('@/lib/client/hooks/use-root-context', () => ({
  usePermissions: () => held,
  useUserRole: () => tier,
}))

const addTeamMembersFn = vi.hoisted(() => vi.fn())
const team = vi.hoisted(() => vi.fn())
vi.mock('@/lib/server/functions/team-people', () => ({ addTeamMembersFn }))
vi.mock('@/lib/client/queries/admin', () => ({
  adminQueries: { onboardingStatus: () => ({ queryKey: ['admin', 'onboarding'] }) },
}))
vi.mock('@/lib/client/queries/settings', () => ({
  settingsQueries: {
    teamMembersAndInvitations: () => ({ queryKey: ['settings', 'team'], queryFn: team }),
  },
}))
const billing = vi.hoisted(() => ({ canChangePlan: true }))
vi.mock('@/lib/client/hooks/use-permission', () => ({
  useCanChangePlan: () => billing.canChangePlan,
}))
vi.mock('@tanstack/react-router', () => ({
  Link: ({ to, children }: { to: string; children: React.ReactNode }) => (
    <a href={to}>{children}</a>
  ),
}))

import {
  InviteTeamSheet,
  inviteEmailProblem,
  isInviteEmail,
  parseInviteEmails,
} from '../invite-team-sheet'

beforeEach(() => {
  held = new Set(ALL_PERMISSIONS)
  tier = 'admin'
  addTeamMembersFn.mockReset()
  team.mockReset()
  team.mockResolvedValue({ seatUsage: { used: 1, limit: null } })
})

function renderSheet(client = new QueryClient()) {
  render(
    <QueryClientProvider client={client}>
      <IntlProvider locale="en">
        <InviteTeamSheet open onOpenChange={() => {}} />
      </IntlProvider>
    </QueryClientProvider>
  )
  return client
}

function addChips(...values: string[]) {
  const input = screen.getByLabelText('Email addresses')
  for (const value of values) {
    fireEvent.change(input, { target: { value } })
    fireEvent.keyDown(input, { key: 'Enter' })
  }
}
afterEach(cleanup)

it('offers only the presets that the signed-in teammate may grant', () => {
  tier = 'member'
  renderSheet()
  const [member, admin] = screen.getAllByRole('radio')
  expect(member.getAttribute('aria-disabled')).not.toBe('true')
  expect(admin.getAttribute('aria-disabled')).toBe('true')
  fireEvent.click(admin)
  expect(member.getAttribute('aria-checked')).toBe('true')
  cleanup()
  tier = 'admin'
  held.delete(PERMISSIONS.BILLING_MANAGE)
  renderSheet()
  expect(screen.getAllByRole('radio')[1].getAttribute('aria-disabled')).toBe('true')
})

it.each([PERMISSIONS.MEMBER_MANAGE, PERMISSIONS.POST_EDIT])(
  'blocks invites without %s even through a setup link',
  (key) => {
    held.delete(key)
    renderSheet()
    addChips('maya@acme.example')
    for (const item of screen.getAllByRole('radio')) {
      expect(item.getAttribute('aria-disabled')).toBe('true')
      fireEvent.click(item)
      expect(item.getAttribute('aria-checked')).toBe('false')
    }
    const send = screen.getByRole('button', { name: /Send 1 invite/ })
    expect(send.hasAttribute('disabled')).toBe(true)
    fireEvent.click(send)
    expect(addTeamMembersFn).not.toHaveBeenCalled()
  }
)

it('reads pasted lists of addresses', () => {
  expect(parseInviteEmails(' A@acme.example, b@acme.example;c@acme.example\nd ')).toEqual([
    'a@acme.example',
    'b@acme.example',
    'c@acme.example',
    'd',
  ])
  expect(isInviteEmail('a@acme.example')).toBe(true)
  expect(isInviteEmail('d')).toBe(false)
})

it('invites each address with the default member role and shows a link when mail is off', async () => {
  addTeamMembersFn.mockImplementation(async ({ data }: { data: { emails: string[] } }) => ({
    ok: true,
    added: [],
    invited: data.emails[0].startsWith('a')
      ? [{ email: data.emails[0], invitationId: 'invite_a', emailSent: true }]
      : [
          {
            email: data.emails[0],
            invitationId: 'invite_b',
            emailSent: false,
            inviteLink: 'https://acme.quackback.test/invite/b',
          },
        ],
  }))
  const client = new QueryClient()
  const invalidate = vi.spyOn(client, 'invalidateQueries')
  render(
    <QueryClientProvider client={client}>
      <IntlProvider locale="en">
        <InviteTeamSheet open onOpenChange={() => {}} />
      </IntlProvider>
    </QueryClientProvider>
  )
  const input = screen.getByLabelText('Email addresses')
  fireEvent.change(input, { target: { value: 'a@acme.example' } })
  fireEvent.keyDown(input, { key: 'Enter' })
  fireEvent.change(input, { target: { value: 'b@acme.example' } })
  expect(screen.getAllByTestId('invite-chip')).toHaveLength(1)
  fireEvent.click(screen.getByRole('button', { name: 'Send 2 invites' }))
  await waitFor(() => expect(addTeamMembersFn).toHaveBeenCalledTimes(2))
  expect(addTeamMembersFn).toHaveBeenNthCalledWith(1, {
    data: { principalIds: [], emails: ['a@acme.example'], role: 'member' },
  })
  expect(addTeamMembersFn).toHaveBeenNthCalledWith(2, {
    data: { principalIds: [], emails: ['b@acme.example'], role: 'member' },
  })
  expect(await screen.findByText('Invited a@acme.example')).toBeTruthy()
  expect(screen.getByText('https://acme.quackback.test/invite/b')).toBeTruthy()
  expect(invalidate).toHaveBeenCalledWith({ queryKey: ['admin', 'onboarding'] })
})

it('keeps a failed address so it can be fixed and resent', async () => {
  addTeamMembersFn.mockResolvedValue({
    ok: false,
    code: 'ALREADY_MEMBER',
    message: 'A team member with this email already exists',
    email: 'a@acme.example',
  })
  render(
    <QueryClientProvider client={new QueryClient()}>
      <IntlProvider locale="en">
        <InviteTeamSheet open onOpenChange={() => {}} />
      </IntlProvider>
    </QueryClientProvider>
  )
  const input = screen.getByLabelText('Email addresses')
  fireEvent.change(input, { target: { value: 'a@acme.example' } })
  fireEvent.click(screen.getByRole('button', { name: 'Send 1 invite' }))
  expect(await screen.findByText('A team member with this email already exists')).toBeTruthy()
  expect(screen.getAllByTestId('invite-chip')).toHaveLength(1)
})

it('says what is wrong with each address that will not send', () => {
  expect(inviteEmailProblem('mia@acme.com')).toBeNull()
  expect(inviteEmailProblem('jordan@acme')).toBe('end')
  expect(inviteEmailProblem('jordan.acme.com')).toBe('at')
  expect(inviteEmailProblem('a@b@c.com')).toBe('format')
})

it('explains each bad chip beside it and still sends the good ones', async () => {
  addTeamMembersFn.mockImplementation(async ({ data }: { data: { emails: string[] } }) => ({
    ok: true,
    added: [],
    invited: [{ email: data.emails[0], invitationId: 'invite_1', emailSent: true }],
  }))
  renderSheet()
  addChips('mia@acme.example', 'jordan@acme')
  const reason = await screen.findByText('jordan@acme is missing the end, like jordan@acme.com.')
  const bad = screen
    .getAllByTestId('invite-chip')
    .find((chip) => chip.textContent?.includes('jordan'))!
  expect(bad.getAttribute('aria-invalid')).toBe('true')
  expect(bad.getAttribute('aria-describedby')).toBe(reason.id)

  fireEvent.click(screen.getByRole('button', { name: 'Send 1 invite' }))
  await waitFor(() => expect(addTeamMembersFn).toHaveBeenCalledTimes(1))
  expect(addTeamMembersFn).toHaveBeenCalledWith({
    data: { principalIds: [], emails: ['mia@acme.example'], role: 'member' },
  })
  expect(await screen.findByText('Invited mia@acme.example')).toBeTruthy()
  expect(screen.getAllByTestId('invite-chip').map((chip) => chip.textContent)).toEqual([
    'jordan@acme',
  ])
})

it('counts pending invites in the seat meter and stops before the limit', async () => {
  team.mockResolvedValue({ seatUsage: { used: 2, members: 1, pendingInvites: 1, limit: 3 } })
  renderSheet()
  expect(await screen.findByText('Seats: 2 of 3 used, counting pending invites')).toBeTruthy()
  expect(screen.getByRole('link', { name: 'Compare plans' }).getAttribute('href')).toBe(
    '/admin/settings/billing'
  )
  addChips('a@acme.example', 'b@acme.example')
  expect(
    await screen.findByText('1 seat left. Remove an address or upgrade your plan.')
  ).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Send 2 invites' }).hasAttribute('disabled')).toBe(true)
})

it('shows no seat meter where seats are unlimited', async () => {
  renderSheet()
  await waitFor(() => expect(team).toHaveBeenCalled())
  expect(screen.queryByText(/Seats:/)).toBeNull()
})

it('turns a seat limit refusal into a clear message', async () => {
  addTeamMembersFn.mockResolvedValue({
    ok: false,
    code: 'SEAT_LIMIT',
    message: 'Not enough seats',
    needed: 1,
    free: 0,
  })
  renderSheet()
  addChips('a@acme.example')
  fireEvent.click(screen.getByRole('button', { name: 'Send 1 invite' }))
  expect(
    await screen.findByText('No seat left for a@acme.example. Upgrade your plan to invite them.')
  ).toBeTruthy()
})

it('opens the address field with an email keyboard on phones', () => {
  renderSheet()
  expect(screen.getByLabelText('Email addresses').getAttribute('inputmode')).toBe('email')
})

it('shows no Compare plans link to someone who cannot open Plan & billing', async () => {
  billing.canChangePlan = false
  try {
    team.mockResolvedValue({ seatUsage: { used: 2, members: 1, pendingInvites: 1, limit: 3 } })
    renderSheet()
    expect(await screen.findByText('Seats: 2 of 3 used, counting pending invites')).toBeTruthy()
    expect(screen.queryByRole('link', { name: 'Compare plans' })).toBeNull()
  } finally {
    billing.canChangePlan = true
  }
})
