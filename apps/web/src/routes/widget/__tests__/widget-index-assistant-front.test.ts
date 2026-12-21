// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'

// The widget fronts conversations with the AI only on the server's verdict
// that it answers now, carried on the conversation read. The stored identity
// and deployment alone never decide it: a workspace switched on and replying
// with no AI set up, off the plan or out of allowance fronts the team.
const conversation = vi.hoisted(() => ({
  assistant: null as { name: string; avatarUrl: string | null } | null,
}))

vi.mock('@/lib/server/functions/widget/portal-session', () => ({
  widgetPortalSessionReusedFn: vi.fn(async () => false),
}))
vi.mock('@/lib/server/functions/widget/portal-origin', () => ({
  getWidgetPortalOriginFn: vi.fn(async () => 'https://portal.example'),
}))
vi.mock('@/lib/server/functions/powered-by', () => ({
  getShowPoweredByFn: vi.fn(async () => true),
}))
vi.mock('@/lib/server/functions/widget/conversation', () => ({
  widgetGetConversationPresenceFn: vi.fn(async () => ({})),
  widgetGetTeamAvatarsFn: vi.fn(async () => []),
  widgetGetMyConversationFn: vi.fn(async () => ({
    conversation: null,
    teamName: 'Acme Team',
    assistant: conversation.assistant,
  })),
}))

const { Route } = await import('../index')

async function loaderAssistant() {
  const loader = Route.options.loader
  if (typeof loader !== 'function') throw new Error('expected a loader function')
  const data = (await loader({
    context: {
      queryClient: {
        ensureQueryData: vi.fn(async () => ({
          boards: [],
          posts: { items: [], hasMore: false },
          statuses: [],
          votedPostIds: [],
          boardPermissions: {},
        })),
        setQueryData: vi.fn(),
      },
      settings: {
        featureFlags: { supportInbox: true },
        publicWidgetConfig: {
          tabs: { messenger: true },
          home: { showTeamAvatars: false },
          messenger: {
            assistant: { enabled: true, respond: true, name: 'Ducky', avatarUrl: null },
          },
        },
      },
      session: undefined,
    },
    location: { search: {} },
  } as never)) as { assistant: unknown }
  return data.assistant
}

describe('widget Home loader: who fronts conversations', () => {
  it('fronts the team when the server says the agent does not answer now', async () => {
    conversation.assistant = null
    expect(await loaderAssistant()).toBeNull()
  })

  it('fronts the AI, as the workspace named it, when the server says it answers', async () => {
    conversation.assistant = { name: 'Quackback AI', avatarUrl: null }
    expect(await loaderAssistant()).toEqual({ name: 'Ducky', avatarUrl: null })
  })
})
