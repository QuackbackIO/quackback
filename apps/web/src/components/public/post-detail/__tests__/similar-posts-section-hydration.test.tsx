// @vitest-environment happy-dom
/**
 * The Related list is a query the server render does not wait for, but its
 * result is streamed to the browser with the page and can reach the query
 * cache before the post hydrates. The server's HTML has no list, so the
 * hydrating render must not draw one either; it appears once hydrated.
 */
import { act, type ReactNode } from 'react'
import { hydrateRoot } from 'react-dom/client'
import { renderToString } from 'react-dom/server'
import { IntlProvider } from 'react-intl'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { describe, expect, it, vi } from 'vitest'
import type { PostId } from '@quackback/ids'
import type { SimilarPost } from '@/lib/server/functions/public-posts'
import { SimilarPostsSection, similarPostsQuery } from '../similar-posts-section'

vi.mock('@tanstack/react-router', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-router')>()),
  Link: ({ children, className }: { children: ReactNode; className?: string }) => (
    <a className={className}>{children}</a>
  ),
}))

vi.mock('@/lib/server/functions/public-posts', () => ({
  findSimilarPostsFn: vi.fn(() => new Promise(() => {})),
}))

const TITLE = 'Dark mode for the widget'
const related = [
  {
    id: 'post_other',
    title: 'Dark mode for the portal',
    boardSlug: 'features',
    voteCount: 3,
    status: null,
  },
] as unknown as SimilarPost[]

function section(client: QueryClient) {
  return (
    <QueryClientProvider client={client}>
      <IntlProvider locale="en" messages={{}} onError={() => {}}>
        <SimilarPostsSection postTitle={TITLE} currentPostId={'post_this' as PostId} />
      </IntlProvider>
    </QueryClientProvider>
  )
}

describe('SimilarPostsSection hydration', () => {
  it('hydrates without error when the streamed list is already cached, then shows it', async () => {
    const container = document.createElement('div')
    container.innerHTML = renderToString(section(new QueryClient()))
    expect(container.textContent).not.toContain('Related')

    const browser = new QueryClient()
    browser.setQueryData(similarPostsQuery(TITLE).queryKey, related)
    const errors: unknown[] = []
    await act(async () => {
      hydrateRoot(container, section(browser), {
        onRecoverableError: (error) => errors.push(error),
      })
    })

    expect(errors).toEqual([])
    expect(container.textContent).toContain('Related')
    expect(container.textContent).toContain('Dark mode for the portal')
  })
})
