// @vitest-environment happy-dom
import '@testing-library/jest-dom/vitest'
import { cleanup, render, screen } from '@testing-library/react'
import type { ComponentType, ReactNode } from 'react'
import { renderToString } from 'react-dom/server'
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
vi.mock('@tanstack/react-router', async (importOriginal) => ({
  useHydrated: (await importOriginal<typeof import('@tanstack/react-router')>()).useHydrated,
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

it('only enables Accept invitation after its click handler is ready', async () => {
  const Page = (Route as unknown as { options: { component: ComponentType } }).options.component
  const container = document.createElement('div')
  container.innerHTML = renderToString(<Page />)
  document.body.append(container)
  const accept = () => screen.getByRole('button', { name: 'Accept invitation' })
  try {
    expect(accept()).toBeDisabled()
    render(<Page />, { container, hydrate: true })
    await screen.findByText('Sam invited you to join Acme.')
    expect(accept()).toBeEnabled()
  } finally {
    container.remove()
  }
})

it('keeps the invitation page to the workspace, the inviter and the one action', async () => {
  const Page = (Route as unknown as { options: { component: ComponentType } }).options.component
  render(<Page />)
  expect(await screen.findByText('Sam invited you to join Acme.')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Accept invitation' })).toBeInTheDocument()
  expect(screen.queryByText('AI-powered insights')).toBeNull()
  expect(screen.queryByText('24 integrations')).toBeNull()
})

it("shows the workspace's logo on a page that does not name it", () => {
  search.token = undefined
  const Page = (Route as unknown as { options: { component: ComponentType } }).options.component
  render(<Page />)
  expect(screen.getByText('Invalid link')).toBeInTheDocument()
  expect(screen.getByRole('img', { name: 'Acme' })).toHaveAttribute('src', '/acme.png')
  expect(screen.queryByText('Quackback')).toBeNull()
})

it.each([
  ['/complete-signup/invite_1', undefined, true],
  ['/complete-signup/invite_1', true as const, false],
  ['/portal-invite/invite_1', undefined, false],
])('%s, branding removed %s: Quackback shown is %s', async (url, removed, shown) => {
  search.token = 'tok'
  search.callbackURL = url
  root.brandingRemoved = removed
  const Page = (Route as unknown as { options: { component: ComponentType } }).options.component
  render(<Page />)
  await screen.findByText('Sam invited you to join Acme.')
  expect(screen.queryByText('Quackback') !== null).toBe(shown)
})
