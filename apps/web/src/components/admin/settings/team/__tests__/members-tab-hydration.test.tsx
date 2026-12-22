// @vitest-environment happy-dom
/**
 * The members table shows a date whose format switches once the page has
 * hydrated. The switch must re-render only the date labels: a formatter in the
 * columns memo would rebuild every column and re-render every row.
 */
import { IntlProvider } from 'react-intl'
import { EnglishIntl, renderInEnglish } from '@/test/english-intl'
import { act } from 'react'
import { hydrateRoot } from 'react-dom/client'
import { renderToString } from 'react-dom/server'
import { ALL_PERMISSIONS } from '@/lib/shared/permissions'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { formatIn, restoreRuntimeLocale, setRuntimeLocale } from '@/test/runtime-locale'
import { formatFirstRenderDate } from '@/components/ui/local-date'
import { MembersTab } from '../members-tab'

const OLD_SIGN_IN = '2026-01-05T20:30:00.000Z'
const VIEWER = { locale: 'de-DE', timeZone: 'Pacific/Kiritimati' }

const { rowRenders } = vi.hoisted(() => ({ rowRenders: { current: 0 } }))

const teamData = {
  members: [
    {
      id: 'principal_admin',
      userId: 'user_admin',
      userName: 'Ada Admin',
      userEmail: 'ada@example.com',
      role: 'admin',
      assignedRole: null,
      lastSignInAt: OLD_SIGN_IN,
    },
    {
      id: 'principal_mate',
      userId: 'user_mate',
      userName: 'Max Mate',
      userEmail: 'max@example.com',
      role: 'member',
      assignedRole: null,
      lastSignInAt: OLD_SIGN_IN,
    },
  ],
  avatarMap: {},
  formattedInvitations: [],
  seatUsage: null,
}

vi.mock('@tanstack/react-query', () => ({
  useSuspenseQuery: () => ({ data: teamData }),
  useQueryClient: () => ({}),
}))
vi.mock('@/lib/client/queries/settings', () => ({
  settingsQueries: { teamMembersAndInvitations: () => ({}) },
}))
vi.mock('@/lib/client/hooks/use-root-context', () => ({
  usePermissions: () => new Set(ALL_PERMISSIONS),
  useSessionContext: () => ({ user: { email: 'ada@example.com' } }),
  useWorkspaceSettings: () => ({ name: 'Acme' }),
}))
vi.mock('@/components/admin/settings/team/add-people-dialog', () => ({
  AddPeopleDialog: () => null,
}))
vi.mock('@/components/admin/settings/team/cloud-ownership-actions', () => ({
  CloudOwnershipActions: () => null,
}))
vi.mock('@/components/admin/settings/team/pending-invitations', () => ({
  getExpiryText: () => ({ text: '', className: '' }),
  formatInviteDate: () => '',
  InvitationActions: () => null,
  InviteLinkRow: () => null,
}))
// Rendered in the actions cell of every other member's row: a re-rendered row
// re-renders it.
vi.mock('@/components/admin/settings/team/member-actions', () => ({
  MemberActions: () => {
    rowRenders.current += 1
    return null
  },
}))

afterEach(() => {
  restoreRuntimeLocale()
  rowRenders.current = 0
})

// The admin's IntlProvider speaks the viewer's language, so dates format in it once hydrated.
const tab = (
  <IntlProvider locale={VIEWER.locale.split('-')[0]!} messages={{}} onError={() => {}}>
    <MembersTab
      currentMember={{
        id: 'principal_admin' as never,
        role: 'admin',
        userId: 'user_admin' as never,
      }}
      canManageMembers
    />
  </IntlProvider>
)

describe('MembersTab hydration', () => {
  it('re-renders only the date labels when hydration ends', async () => {
    setRuntimeLocale('en-GB', 'America/Los_Angeles')
    const container = document.createElement('div')
    container.innerHTML = renderToString(tab)
    // The first render formats in the page's language with the server's fixed zone.
    expect(container.textContent).toContain(formatFirstRenderDate(new Date(OLD_SIGN_IN), {}, 'de'))

    const serverRenders = rowRenders.current
    expect(serverRenders).toBeGreaterThan(0)

    rowRenders.current = 0
    setRuntimeLocale(VIEWER.locale, VIEWER.timeZone)
    const errors: unknown[] = []
    await act(async () => {
      hydrateRoot(container, tab, { onRecoverableError: (error) => errors.push(error) })
    })

    expect(errors).toEqual([])
    // The label switched to the viewer's format...
    expect(container.textContent).toContain(formatIn(VIEWER.locale, VIEWER.timeZone, OLD_SIGN_IN))
    // ...and each row rendered once, in the hydrating pass, as it did on the server.
    expect(rowRenders.current).toBe(serverRenders)
  })
})

describe('MembersTab opened from search', () => {
  it('starts filtered to the teammate a search result named', () => {
    const html = renderToString(
      <EnglishIntl>
        <MembersTab
          currentMember={{
            id: 'principal_admin' as never,
            role: 'admin',
            userId: 'user_admin' as never,
          }}
          canManageMembers
          initialSearch="max@example.com"
        />
      </EnglishIntl>
    )
    expect(html).toContain('Max Mate')
    expect(html).not.toContain('Ada Admin')
  })
})

describe('MembersTab when the search link changes', () => {
  it('follows a new teammate link while already open', async () => {
    const { cleanup } = await import('@testing-library/react')
    const props = {
      currentMember: {
        id: 'principal_admin' as never,
        role: 'admin' as const,
        userId: 'user_admin' as never,
      },
      canManageMembers: true,
    }
    const view = renderInEnglish(<MembersTab {...props} initialSearch="max@example.com" />)
    expect(view.container.textContent).toContain('Max Mate')
    expect(view.container.textContent).not.toContain('Ada Admin')
    view.rerender(<MembersTab {...props} initialSearch="ada@example.com" />)
    expect(view.container.textContent).toContain('Ada Admin')
    expect(view.container.textContent).not.toContain('Max Mate')
    cleanup()
  })
})
