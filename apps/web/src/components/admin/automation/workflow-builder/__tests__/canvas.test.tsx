// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, screen } from '@testing-library/react'
import { englishIntl as intl, renderInEnglish } from '@/test/english-intl'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  ROOT_LOCATION,
  createStep,
  insertStepAt,
  newTree,
  type TreeStep,
} from '../../workflow-graph'
import { WorkflowEntitiesProvider } from '../entities'
import { WorkflowBuilderCanvas } from '../canvas'

// The canvas only needs entities for id -> display-name lookups; keep the
// provider's own data hooks trivial so this test doesn't have to pull in the
// full inbox nav sidebar / server functions those hooks normally call.
vi.mock('@/lib/client/hooks/use-team-members', () => ({
  useAdminTeamMembers: () => ({ data: [] }),
}))
vi.mock('@/lib/client/queries/inbox-teams', () => ({
  useInboxTeams: () => ({ data: [] }),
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

afterEach(cleanup)

function renderCanvas(props: Partial<Parameters<typeof WorkflowBuilderCanvas>[0]> = {}) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const onSelectNode = vi.fn()
  const onSelectInsertion = vi.fn()
  const onRemoveStep = vi.fn()
  const utils = renderInEnglish(
    <QueryClientProvider client={queryClient}>
      <WorkflowEntitiesProvider>
        <WorkflowBuilderCanvas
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
  )
  return { ...utils, onSelectNode, onSelectInsertion, onRemoveStep }
}

describe('WorkflowBuilderCanvas', () => {
  it('renders the trigger card and a trailing Add step node for an empty tree', async () => {
    renderCanvas()
    expect(await screen.findByText('New conversation')).toBeInTheDocument()
    expect(await screen.findByText('Trigger')).toBeInTheDocument()
    expect(await screen.findByText('Add step')).toBeInTheDocument()
  })

  it('selects the trigger card on click', async () => {
    const { onSelectNode } = renderCanvas()
    const trigger = await screen.findByText('New conversation')
    fireEvent.click(trigger)
    expect(onSelectNode).toHaveBeenCalledWith('trigger')
  })

  it('opens the palette at the root insertion point via the Add step node', async () => {
    const { onSelectInsertion } = renderCanvas()
    const add = await screen.findByText('Add step')
    fireEvent.click(add)
    expect(onSelectInsertion).toHaveBeenCalledWith(ROOT_LOCATION, 0)
  })

  it('shows each path as a selectable rule with a distinct fallback', async () => {
    let tree = newTree()
    const branch = createStep(tree, 'branch', intl) as Extract<TreeStep, { kind: 'branch' }>
    tree = insertStepAt(tree, ROOT_LOCATION, 0, branch)
    const { onSelectNode } = renderCanvas({ tree })
    expect(await screen.findByText('Split into paths')).toBeInTheDocument()
    fireEvent.click(screen.getByText('Choose a condition'))
    expect(onSelectNode).toHaveBeenCalledWith(branch.id, branch.paths[0]!.key)
    fireEvent.click(screen.getByText('Otherwise'))
    expect(onSelectNode).toHaveBeenLastCalledWith(branch.id, branch.paths[1]!.key)
  })

  it('shows the warn icon and amber ring context for a step with an issue', async () => {
    let tree = newTree()
    const action: TreeStep = {
      id: 'act-1',
      kind: 'action',
      action: { type: 'assign_team', teamId: '' },
    }
    tree = insertStepAt(tree, ROOT_LOCATION, 0, action)

    renderCanvas({ tree, stepIssues: new Map([['act-1', 'Choose a team to assign']]) })

    const card = await screen.findByText('Assign to team')
    expect(card.closest('button')).toHaveClass('border-warning/60')
  })
})
