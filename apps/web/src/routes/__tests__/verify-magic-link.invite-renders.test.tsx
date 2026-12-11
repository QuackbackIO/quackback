// @vitest-environment happy-dom
import '@testing-library/jest-dom/vitest'
import { cleanup, render, screen } from '@testing-library/react'
import type { ComponentType, ReactNode } from 'react'
import { afterEach, expect, it, vi } from 'vitest'

const search = vi.hoisted(() => ({
  token: 'tok' as string | undefined,
  callbackURL: '/accept-invitation/invite_01h455vb4pex5vsknk084sn02q',
  errorCallbackURL: undefined as string | undefined,
}))
const root = vi.hoisted(() => ({
  brandingRemoved: undefined as true | undefined,
  settings: { name: 'Acme', brandingData: { name: 'Acme', logoUrl: '/acme.png' } },
}))
vi.mock('@tanstack/react-router', () => ({
  Link: ({ children }: { children: ReactNode }) => <a href="/">{children}</a>,
  useRouteContext: ({ select }: { select: (context: typeof root) => unknown }) => select(root),
  createFileRoute: () => (options: { component: ComponentType }) => ({
    options,
    useSearch: () => search,
  }),
}))
vi.mock('@/lib/server/functions/invitations', () => ({
  getInviteBrandingFn: async () => ({
    workspaceName: 'Acme',
    logoUrl: null,
    inviterName: 'Sam',
  }),
}))
vi.mock('@/lib/shared/parse-invitation-id', () => ({
  parseInvitationId: (url: string | undefined) => (url ? 'invite_1' : null),
}))

import { Route } from '../verify-magic-link'

afterEach(cleanup)

it('keeps the invitation page to the workspace, the inviter and the one action', async () => {
  const Page = (Route as unknown as { options: { component: ComponentType } }).options.component
  render(<Page />)
  expect(await screen.findByText('Sam invited you to join Acme.')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Accept invitation' })).toBeInTheDocument()
  expect(screen.queryByText('AI-powered insights')).toBeNull()
  expect(screen.queryByText('24 integrations')).toBeNull()
})

it.each([
  [undefined, true],
  [true as const, false],
])('shows the Quackback mark unless branding removal is bought (%s)', async (removed, shown) => {
  root.brandingRemoved = removed
  const Page = (Route as unknown as { options: { component: ComponentType } }).options.component
  render(<Page />)
  await screen.findByText('Sam invited you to join Acme.')
  expect(screen.queryByText('Quackback') !== null).toBe(shown)
})

it("puts the workspace's logo in Quackback's place on a page that does not show it", () => {
  search.token = undefined
  root.brandingRemoved = true
  const Page = (Route as unknown as { options: { component: ComponentType } }).options.component
  render(<Page />)
  expect(screen.getByText('Invalid link')).toBeInTheDocument()
  expect(screen.getByRole('img', { name: 'Acme' })).toHaveAttribute('src', '/acme.png')
  expect(screen.queryByText('Quackback')).toBeNull()
})
