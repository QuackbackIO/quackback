// @vitest-environment happy-dom
/**
 * The branch step editor: reorder/remove path mechanics (CF7a/b — adopted
 * usePathRemovalConfirm + the shared movePathAdjacent helper instead of its
 * own hand-rolled index-keyed confirm flow and swap logic). This suite
 * exercises those mechanics directly; ConditionEditor's own rendering is
 * covered by condition-editor.test.tsx.
 */
import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, screen, within } from '@testing-library/react'
import { englishIntl as intl, renderInEnglish } from '@/test/english-intl'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { WorkflowEntitiesProvider } from '../../entities'
import { appendPath } from '../../paths'
import { BranchEditor } from '../branch-editor'
import { createStep, newTree, type TreeStep } from '../../../workflow-graph'

// The viewer may read every list these controls load; the permission gates
// themselves are pinned in components/admin/__tests__/permission-gated-reads.test.tsx.
vi.mock('@/lib/client/hooks/use-permission', () => ({ usePermission: () => true }))
// Base UI's DropdownMenu needs pointer-capture APIs happy-dom doesn't
// implement (same class of issue noted in csat-editor.test.tsx) —
// ConditionEditor renders one for its field picker, unused by these tests.
vi.mock('@/components/ui/dropdown-menu', () => ({
  DropdownMenu: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DropdownMenuTrigger: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  DropdownMenuContent: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DropdownMenuItem: ({
    children,
    onClick,
  }: {
    children: React.ReactNode
    onClick?: () => void
  }) => (
    <button type="button" onClick={onClick}>
      {children}
    </button>
  ),
}))

afterEach(cleanup)

type BranchStep = Extract<TreeStep, { kind: 'branch' }>

function StatefulEditor({ initial }: { initial: BranchStep }) {
  const [step, setStep] = useState<TreeStep>(initial)
  const [pathKey, setPathKey] = useState<string>()
  if (step.kind !== 'branch') throw new Error('expected branch')
  return (
    <>
      <output data-testid="keys">{step.paths.map((p) => p.key).join(',')}</output>
      <BranchEditor
        step={step}
        onChange={setStep}
        location={{ path: [] }}
        pathKey={pathKey}
        onSelect={(_, key) => setPathKey(key)}
        onAddPath={(current, otherwise) => {
          const { next, key } = appendPath(current, intl, otherwise)
          setStep(next)
          setPathKey(key)
        }}
        onInsert={vi.fn()}
      />
    </>
  )
}

function freshStep(): BranchStep {
  const tree = newTree()
  return createStep(tree, 'branch', intl) as BranchStep
}

function renderEditor(initial: BranchStep) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return renderInEnglish(
    <QueryClientProvider client={queryClient}>
      <WorkflowEntitiesProvider>
        <StatefulEditor initial={initial} />
      </WorkflowEntitiesProvider>
    </QueryClientProvider>
  )
}

describe('BranchEditor', () => {
  it('keeps the final Otherwise path unconditional and last', () => {
    renderEditor(freshStep())
    expect(screen.queryByText('Add an Otherwise path')).toBeNull()
    fireEvent.click(screen.getByText('Otherwise'))
    expect(screen.queryByLabelText('Move path up')).toBeNull()
    expect(screen.queryByLabelText('Move path down')).toBeNull()
    expect(screen.queryByText('Runs when')).toBeNull()
    expect(screen.getByText('Path 2 of 2')).toBeInTheDocument()
  })

  it('inserts a new condition before Otherwise and opens the new path', () => {
    renderEditor(freshStep())
    fireEvent.click(screen.getByText('Add path'))
    expect(screen.getByTestId('keys')).toHaveTextContent('Path 1,Path 2,Otherwise')
    expect(screen.getByText('Path 2 of 3')).toBeInTheDocument()
    expect(screen.getByLabelText('Move path down')).toBeDisabled()
  })

  it('swaps adjacent paths while keeping the selected path open', () => {
    renderEditor(appendPath(freshStep(), intl).next)
    fireEvent.click(screen.getAllByText('Choose a condition')[0]!)
    fireEvent.click(screen.getByLabelText('Move path down'))
    expect(screen.getByTestId('keys')).toHaveTextContent('Path 2,Path 1,Otherwise')
    expect(screen.getByText('Path 2 of 3')).toBeInTheDocument()
    expect(screen.getByLabelText('Move path down')).toBeDisabled()
    fireEvent.click(screen.getByLabelText('Move path up'))
    expect(screen.getByTestId('keys')).toHaveTextContent('Path 1,Path 2,Otherwise')
  })

  it('does not move a condition outside the available slots', () => {
    renderEditor(freshStep())
    fireEvent.click(screen.getByText('Choose a condition'))
    expect(screen.queryByText(/everything matches/)).toBeNull()
    expect(screen.getByLabelText('Choose a field')).toBeTruthy()
    expect(screen.getByLabelText('Move path up')).toBeDisabled()
    expect(screen.getByLabelText('Move path down')).toBeDisabled()
  })

  it('removes an empty path immediately and lets the user restore Otherwise', () => {
    renderEditor(freshStep())
    fireEvent.click(screen.getByText('Otherwise'))
    fireEvent.click(screen.getByText('Remove path'))
    expect(screen.getByTestId('keys')).toHaveTextContent(/^Path 1$/)
    fireEvent.click(screen.getByText('Add an Otherwise path'))
    expect(screen.getByText('Otherwise')).toBeInTheDocument()
  })

  it('confirms removal of the selected path and its nested steps', () => {
    const step = freshStep()
    step.paths[1]!.steps = [{ id: 'a1', kind: 'action', action: { type: 'close' } }]
    renderEditor(step)
    fireEvent.click(screen.getByText('Otherwise'))
    fireEvent.click(screen.getByText('Remove path'))
    expect(screen.getByText('Remove “Otherwise”?')).toBeInTheDocument()
    expect(screen.getByText(/Its 1 step will be removed with it\./)).toBeInTheDocument()
    expect(screen.getByTestId('keys')).toHaveTextContent('Path 1,Otherwise')
    fireEvent.click(within(screen.getByRole('alertdialog')).getByText('Delete'))
    expect(screen.getByTestId('keys')).toHaveTextContent(/^Path 1$/)
  })

  it('keeps path keys unique and preserves the selection when renaming', () => {
    renderEditor(freshStep())
    fireEvent.click(screen.getByText('Choose a condition'))
    const input = screen.getByDisplayValue('Path 1')
    fireEvent.change(input, { target: { value: 'Otherwise' } })
    fireEvent.blur(input)
    expect(screen.getByTestId('keys')).toHaveTextContent('Path 1,Otherwise')
    fireEvent.change(input, { target: { value: 'VIP customers' } })
    fireEvent.blur(input)
    expect(screen.getByDisplayValue('VIP customers')).toBeTruthy()
    expect(screen.getByTestId('keys')).toHaveTextContent('VIP customers,Otherwise')
  })
})
