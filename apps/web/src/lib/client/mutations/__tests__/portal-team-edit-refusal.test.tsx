// @vitest-environment happy-dom
/**
 * A teammate's edit from the portal post page that is refused for a file
 * says so under the files (teamEditError), not in a generic toast. Any other
 * failure still toasts.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, renderHook } from '@testing-library/react'
import { IntlProvider } from 'react-intl'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { PostId, PostStatusId } from '@quackback/ids'
import { PortalPermissionsProvider } from '@/lib/client/hooks/use-portal-permissions'
import { attachmentRefusalCodeOf } from '@/lib/shared/files/attachment-refusal'
import { PERMISSIONS } from '@/lib/shared/permissions'

const server = vi.hoisted(() => ({ result: null as unknown }))
vi.mock('@/lib/server/functions/posts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/functions/posts')>()),
  updatePostFn: vi.fn(async () => {
    if (server.result instanceof Error) throw server.result
    return server.result
  }),
}))

const errors = vi.hoisted(() => [] as string[])
vi.mock('sonner', () => ({
  toast: Object.assign(vi.fn(), {
    error: (message: string) => errors.push(message),
    success: vi.fn(),
    dismiss: vi.fn(),
  }),
}))
vi.mock('@tanstack/react-router', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-router')>()),
  useNavigate: () => vi.fn(),
}))

const { usePortalTeamPostActions } = await import('../portal-team-post-actions')

const POST = 'post_aaaaaaaaaaaaaaaaaaaaaaaaaa' as PostId
const OPEN = 'post_status_aaaaaaaaaaaaaaaaaaaaaaaaaa' as PostStatusId

function render() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return renderHook(
    () =>
      usePortalTeamPostActions({
        postId: POST,
        post: { id: POST, statusId: OPEN } as never,
        boardSlug: 'ideas',
      }),
    {
      wrapper: ({ children }) => (
        <QueryClientProvider client={client}>
          <IntlProvider locale="en" messages={{}}>
            <PortalPermissionsProvider permissionKeys={[PERMISSIONS.POST_EDIT]}>
              {children}
            </PortalPermissionsProvider>
          </IntlProvider>
        </QueryClientProvider>
      ),
    }
  )
}

const edit = { title: 'Crash', content: '', attachments: [{ fileId: 'file_gone' }] }

describe("a teammate's portal edit", () => {
  beforeEach(() => {
    errors.length = 0
  })

  it('words a refused file under the files, with no toast', async () => {
    server.result = { ok: false, code: 'FILE_EXPIRED', message: 'A file is no longer available.' }
    const { result } = render()

    await act(() => result.current.saveEditAsTeam!(edit))

    await vi.waitFor(() =>
      expect(attachmentRefusalCodeOf(result.current.teamEditError)).toBe('FILE_EXPIRED')
    )
    expect(errors).toEqual([])
  })

  it('still toasts any other failure', async () => {
    server.result = new Error('Network down')
    const { result } = render()

    await act(() => result.current.saveEditAsTeam!(edit))

    expect(errors).toHaveLength(1)
  })
})
