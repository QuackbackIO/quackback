// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createId } from '@quackback/ids'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { IntlProvider } from 'react-intl'
import { englishIntl as intl } from '@/test/english-intl'
import {
  ROOT_LOCATION,
  createStep,
  insertStepAt,
  newTree,
  type TreeStep,
} from '../../workflow-graph'
import { WorkflowEntitiesProvider } from '../entities'
import { StepList } from '../step-list'

vi.mock('@/lib/client/hooks/use-team-members', () => ({
  useAdminTeamMembers: () => ({ data: [] }),
}))
const inboxTeams = vi.fn(() => ({ data: [] as { id: string; name: string }[], isLoading: false }))
vi.mock('@/lib/client/queries/inbox-teams', () => ({
  useInboxTeams: () => inboxTeams(),
}))
vi.mock('@/lib/server/functions/conversation-tags', () => ({
  fetchConversationTagsFn: vi.fn(async () => []),
}))
vi.mock('@/lib/server/functions/sla', () => ({
  listSlaPolicyOptionsFn: vi.fn(async () => []),
}))
vi.mock('@/lib/client/queries/conversation-attributes', () => ({
  conversationAttributeQueries: {
    registry: () => ({ queryKey: ['test', 'attributes'], queryFn: async () => [] }),
  },
}))
vi.mock('@/lib/client/queries/settings', () => ({
  settingsQueries: {
    workflowAbandonedAutoClose: () => ({
      queryKey: ['test', 'abandoned'],
      queryFn: async () => ({ enabled: false, waitMinutes: 5, keepIfEmailCaptured: true }),
    }),
  },
}))

afterEach(() => {
  cleanup()
  inboxTeams.mockReset()
})

function renderList(
  props: Partial<Parameters<typeof StepList>[0]> = {},
  missingAssignmentIds?: string[]
) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const onSelectNode = vi.fn()
  const onSelectInsertion = vi.fn()
  const onRemoveStep = vi.fn()
  const utils = render(
    <IntlProvider locale="en" defaultLocale="en" messages={{}}>
      <QueryClientProvider client={queryClient}>
        <WorkflowEntitiesProvider missingAssignmentIds={missingAssignmentIds}>
          <StepList
            tree={newTree()}
            triggerLabel="New conversation"
            triggerChannels={[]}
            selection={null}
            stepIssues={new Map()}
            onSelectNode={onSelectNode}
            onSelectInsertion={onSelectInsertion}
            onRemoveStep={onRemoveStep}
            {...props}
          />
        </WorkflowEntitiesProvider>
      </QueryClientProvider>
    </IntlProvider>
  )
  return { ...utils, onSelectNode, onSelectInsertion, onRemoveStep }
}

describe('StepList', () => {
  it('renders the trigger card and a trailing Add step for an empty tree', async () => {
    renderList()
    expect(await screen.findByText('New conversation')).toBeInTheDocument()
    expect(await screen.findByText('Trigger')).toBeInTheDocument()
    expect(await screen.findByText('Add step')).toBeInTheDocument()
  })

  it('selects the trigger card on click', async () => {
    const { onSelectNode } = renderList()
    const trigger = await screen.findByText('New conversation')
    fireEvent.click(trigger)
    expect(onSelectNode).toHaveBeenCalledWith('trigger')
  })

  it('opens the palette at the root insertion point via the Add step node', async () => {
    const { onSelectInsertion } = renderList()
    const add = await screen.findByText('Add step')
    fireEvent.click(add)
    expect(onSelectInsertion).toHaveBeenCalledWith(ROOT_LOCATION, 0)
  })

  it('shows each path as a selectable rule with a distinct fallback', async () => {
    let tree = newTree()
    const branch = createStep(tree, 'branch', intl) as Extract<TreeStep, { kind: 'branch' }>
    tree = insertStepAt(tree, ROOT_LOCATION, 0, branch)
    const { onSelectNode } = renderList({ tree })
    expect(await screen.findByText('Split into paths')).toBeInTheDocument()
    fireEvent.click(screen.getByText('Choose a condition'))
    expect(onSelectNode).toHaveBeenCalledWith(branch.id, branch.paths[0]!.key)
    fireEvent.click(screen.getByText('Otherwise'))
    expect(onSelectNode).toHaveBeenLastCalledWith(branch.id, branch.paths[1]!.key)
  })

  it('keeps stored team IDs out of the paths while the team list loads', () => {
    const tree = newTree()
    const branch = createStep(tree, 'branch', intl) as Extract<TreeStep, { kind: 'branch' }>
    const teamId = 'team_studio'
    branch.paths[0]!.steps = [{ kind: 'action', id: 'a', action: { type: 'assign_team', teamId } }]
    const props = { tree: insertStepAt(tree, ROOT_LOCATION, 0, branch) }
    inboxTeams.mockReturnValue({ data: [], isLoading: true })
    const pending = renderList(props)
    expect(pending.container).not.toHaveTextContent(teamId)
    expect(pending.container).not.toHaveTextContent('Choose a team')
    expect(pending.container).toHaveTextContent('…')
    pending.unmount()
    inboxTeams.mockReturnValue({ data: [{ id: teamId, name: 'Studio' }], isLoading: false })
    expect(renderList(props).container).toHaveTextContent('Studio')
  })

  const agent = createId('principal')
  const team = createId('team')
  it.each([
    [{ type: 'assign_agent', principalId: agent }, 'Skipped: this teammate is no longer here'],
    [{ type: 'assign_team', teamId: team }, 'Skipped: this team no longer exists'],
  ] as const)('warns about a missing assignment without a validation error', (action, text) => {
    const tree = insertStepAt(newTree(), ROOT_LOCATION, 0, { id: 'route', kind: 'action', action })
    renderList({ tree }, [agent, team])
    expect(screen.getByText(text).closest('button')).toHaveClass('border-warning/60')
  })

  it('warns about a deleted team on a branch path', () => {
    const tree = newTree()
    const branch = createStep(tree, 'branch', intl)
    if (branch.kind !== 'branch') throw new Error('Expected branch')
    branch.paths[0]!.steps = [
      { kind: 'action', id: 'a', action: { type: 'assign_team', teamId: team } },
    ]
    renderList({ tree: insertStepAt(tree, ROOT_LOCATION, 0, branch) }, [team])
    expect(
      screen.getByText('Skipped: this team no longer exists').closest('button')
    ).toHaveAttribute('data-issue', 'true')
  })

  it.each(['malformed', agent])(
    'does not treat missing roster labels as proof of removal (%s)',
    (principalId) => {
      const tree = insertStepAt(newTree(), ROOT_LOCATION, 0, {
        id: 'route',
        kind: 'action',
        action: { type: 'assign_agent', principalId },
      })
      expect(renderList({ tree }).container).not.toHaveTextContent('Skipped:')
    }
  )

  it.each([{ isFetching: true }, { isError: true }])(
    'suppresses a cached warning during a refresh or after failure (%j)',
    (state) => {
      const tree = insertStepAt(newTree(), ROOT_LOCATION, 0, {
        id: 'route',
        kind: 'action',
        action: { type: 'assign_team', teamId: team },
      })
      inboxTeams.mockReturnValue({ data: [], isLoading: false, ...state })
      expect(renderList({ tree }, [team]).container).not.toHaveTextContent('Skipped:')
    }
  )

  it('does not flash stored action IDs before their labels arrive', () => {
    const tree = newTree()
    const action: TreeStep = {
      id: 'tag',
      kind: 'action',
      action: { type: 'add_tag', tagId: 'tag_internal_id' },
    }
    const { container } = renderList({ tree: insertStepAt(tree, ROOT_LOCATION, 0, action) })
    expect(container).not.toHaveTextContent('tag_internal_id')
    expect(container).toHaveTextContent('…')
  })

  it('shows the warn icon and amber ring context for a step with an issue', async () => {
    let tree = newTree()
    const action: TreeStep = {
      id: 'act-1',
      kind: 'action',
      action: { type: 'assign_team', teamId: '' },
    }
    tree = insertStepAt(tree, ROOT_LOCATION, 0, action)

    renderList({ tree, stepIssues: new Map([['act-1', 'Choose a team to assign']]) })

    const card = await screen.findByText('Assign to team')
    expect(card.closest('button')).toHaveClass('border-warning/60')
  })
})
