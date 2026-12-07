// @vitest-environment happy-dom
import { useState } from 'react'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { IntlProvider } from 'react-intl'
import '@testing-library/jest-dom/vitest'
import { afterEach, expect, it } from 'vitest'
import { GoalSelector } from '../goal-selector'
import type { OnboardingOutcome } from '@/lib/shared/db-types'

afterEach(cleanup)

function Picker({ initial }: { initial: OnboardingOutcome[] }) {
  const [goals, setGoals] = useState<OnboardingOutcome[]>(initial)
  return (
    <>
      <GoalSelector goals={goals} onGoalsChange={setGoals} />
      <output data-testid="order">{goals.join(',')}</output>
    </>
  )
}

function renderPicker(initial: OnboardingOutcome[] = ['product_feedback']) {
  return render(
    <IntlProvider locale="en">
      <Picker initial={initial} />
    </IntlProvider>
  )
}

it('selects multiple products with the keyboard and offers no private choice', async () => {
  const user = userEvent.setup()
  renderPicker()
  const support = screen.getByRole('button', { name: 'Support inbox' })
  support.focus()
  await user.keyboard(' ')
  expect(support).toHaveAttribute('aria-pressed', 'true')
  await user.click(screen.getByRole('button', { name: 'Help center' }))
  expect(screen.getByRole('button', { name: 'Help center' })).toHaveAttribute(
    'aria-pressed',
    'true'
  )
  expect(screen.getByRole('button', { name: 'Feedback & roadmap' })).toHaveAttribute(
    'aria-pressed',
    'true'
  )
  expect(screen.queryByRole('checkbox')).toBeNull()
  expect(screen.queryByText(/private/i)).toBeNull()
})

// The group is named by its question alone; the hint describes it.
it('names the group by its question and describes it with the hint', () => {
  renderPicker()
  const group = screen.getByRole('group', { name: 'Which modules do you want?' })
  const hint = document.getElementById(group.getAttribute('aria-describedby')!.split(' ')[0]!)
  expect(hint).toHaveTextContent('Pick any')
  expect(hint?.tagName).toBe('P')
  // Nothing in the group is a live region: toggling a goal announces nothing.
  expect(group.querySelector('[aria-live]')).toBeNull()
})

// Only the moment of consequence is announced: trying to continue with nothing
// picked. Removing a goal on its way to picking another stays quiet.
it('asks for a pick only when the form needs one', async () => {
  const user = userEvent.setup()
  const { rerender } = renderPicker()
  await user.click(screen.getByRole('button', { name: 'Feedback & roadmap' }))
  expect(screen.queryByText('Pick at least one')).toBeNull()

  rerender(
    <IntlProvider locale="en">
      <GoalSelector goals={[]} onGoalsChange={() => {}} required />
    </IntlProvider>
  )
  expect(screen.getByRole('alert')).toHaveTextContent('Pick at least one')

  rerender(
    <IntlProvider locale="en">
      <GoalSelector goals={['status_page']} onGoalsChange={() => {}} required />
    </IntlProvider>
  )
  expect(screen.queryByRole('alert')).toBeNull()
  expect(screen.getByText('Pick any')).toBeInTheDocument()
})

// Every module picked gets its own tab in the launch plan, so no pick is
// singled out as where it starts; the order picked is still kept.
it('says each module gets its own steps, singles none out, and keeps pick order', async () => {
  const user = userEvent.setup()
  renderPicker([])
  const group = screen.getByRole('group', { name: 'Which modules do you want?' })
  expect(group).toHaveAccessibleDescription(
    /Each one you add gets its own steps in your launch plan\./
  )
  expect(screen.getByText('You can add or remove these later in Settings.')).toBeInTheDocument()

  const support = screen.getByRole('button', { name: 'Support inbox' })
  const help = screen.getByRole('button', { name: 'Help center' })
  await user.click(support)
  await user.click(help)

  expect(screen.getByTestId('order')).toHaveTextContent('customer_support,help_center')
  expect(screen.queryByText('Starts here')).toBeNull()
  expect(screen.queryByText(/launch plan starts with/)).toBeNull()
  expect(support).toHaveAccessibleDescription('Live chat and email')
})
