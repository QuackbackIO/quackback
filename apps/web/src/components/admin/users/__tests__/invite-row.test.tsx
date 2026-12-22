// @vitest-environment happy-dom
import { describe, it, expect, afterEach, vi } from 'vitest'
import { screen, cleanup, fireEvent } from '@testing-library/react'
import { renderInEnglish } from '@/test/english-intl'

vi.mock('@/lib/server/functions/portal-invites', () => ({ getPortalInviteLinkFn: vi.fn() }))

const { InviteRow } = await import('../invite-row')
const { InviteSentNotice } = await import('../invite-people-dialog')

afterEach(cleanup)

const invite = (status: string, lastSentAt: string | null) => ({
  id: 'invite_1',
  email: 'you@example.com',
  status,
  createdAt: '2026-05-20T10:00:00.000Z',
  expiresAt: '2026-06-19T10:00:00.000Z',
  lastSentAt,
})

/** The line under the address: when it was sent, or why it is held. */
const detail = () => document.querySelector('li p + p')?.textContent ?? ''

function renderRow(status: string, lastSentAt: string | null, onRevoke = vi.fn()) {
  renderInEnglish(
    <ul>
      <InviteRow
        invite={invite(status, lastSentAt)}
        onRevoke={onRevoke}
        onResend={vi.fn()}
        revoking={false}
        resending={false}
      />
    </ul>
  )
  return onRevoke
}

describe('<InviteRow>', () => {
  it('does not claim that an invitation that expired on hold was sent', () => {
    renderRow('expired', null)
    expect(detail()).toMatch(/^Expired /)
    expect(screen.queryByText(/^Sent /)).toBeNull()
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('does not give a send date for an invitation revoked while on hold', () => {
    renderRow('canceled', null)
    expect(screen.getByText('Revoked')).toBeInTheDocument()
    expect(detail()).not.toMatch(/^Sent /)
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('keeps the send date when a sent invitation is revoked', () => {
    renderRow('canceled', '2026-05-20T10:00:00.000Z')
    expect(screen.getByText('Revoked')).toBeInTheDocument()
    expect(detail()).toMatch(/^Sent /)
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('shows a pending invitation with its send date and all three actions', () => {
    renderRow('pending', '2026-05-20T10:00:00.000Z')
    expect(screen.getByText('Pending')).toBeInTheDocument()
    expect(detail()).toMatch(/^Sent /)
    expect(screen.getAllByRole('button').map((button) => button.textContent)).toEqual([
      'Copy link',
      'Resend',
      'Revoke',
    ])
  })

  it('shows a held invitation as held, says when it is sent, and only lets it be revoked', () => {
    const onRevoke = renderRow('held', null)
    expect(screen.getByText('Held')).toBeInTheDocument()
    // It has not been sent, so it shows no send date, and has no link to copy or resend.
    expect(detail()).toBe(
      "Over today's invitation limit. It is sent automatically when the limit allows."
    )
    expect(screen.getAllByRole('button').map((button) => button.textContent)).toEqual(['Revoke'])

    fireEvent.click(screen.getByRole('button', { name: 'Revoke' }))
    fireEvent.click(screen.getByRole('button', { name: 'Confirm revoke' }))
    expect(onRevoke).toHaveBeenCalledExactlyOnceWith('invite_1')
  })
})

describe('<InviteSentNotice>', () => {
  it('says how many invitations were sent', () => {
    renderInEnglish(<InviteSentNotice sent={3} held={0} />)
    expect(screen.getByRole('status').textContent).toBe('Sent 3 invites.')
  })

  it('says how many were sent and how many are held', () => {
    renderInEnglish(<InviteSentNotice sent={2} held={1} />)
    expect(screen.getByRole('status').textContent).toBe(
      "Sent 2 invites. 1 invite held until today's limit allows."
    )
  })

  it('does not claim a send when every invitation is held', () => {
    renderInEnglish(<InviteSentNotice sent={0} held={2} />)
    expect(screen.getByRole('status').textContent).toBe(
      "2 invites held until today's limit allows."
    )
  })
})
