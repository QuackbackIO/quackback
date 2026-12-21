// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { renderInEnglish } from '@/test/english-intl'
import { StatusLifecycleStepper } from '../status-lifecycle-stepper'

afterEach(cleanup)

describe('StatusLifecycleStepper', () => {
  it('offers every status in order, with the picked one checked', () => {
    renderInEnglish(
      <StatusLifecycleStepper
        kind="maintenance"
        current="scheduled"
        target="completed"
        onSelect={vi.fn()}
      />
    )
    const radios = screen.getAllByRole('radio')
    expect(radios.map((r) => r.textContent)).toEqual([
      'Scheduled',
      'In progress',
      'Verifying',
      'Completed',
    ])
    expect(radios.map((r) => r.getAttribute('aria-checked'))).toEqual([
      'false',
      'false',
      'false',
      'true',
    ])
  })

  it('picks any status with one click, forwards or back', async () => {
    const onSelect = vi.fn()
    renderInEnglish(
      <StatusLifecycleStepper
        kind="incident"
        current="identified"
        target="identified"
        onSelect={onSelect}
      />
    )
    await userEvent.click(screen.getByRole('radio', { name: 'Resolved' }))
    await userEvent.click(screen.getByRole('radio', { name: 'Investigating' }))
    expect(onSelect.mock.calls).toEqual([['resolved'], ['investigating']])
  })

  it('moves with the arrow keys', async () => {
    const onSelect = vi.fn()
    renderInEnglish(
      <StatusLifecycleStepper
        kind="incident"
        current="identified"
        target="identified"
        onSelect={onSelect}
      />
    )
    screen.getByRole('radio', { name: 'Identified' }).focus()
    await userEvent.keyboard('{ArrowRight}')
    expect(onSelect).toHaveBeenLastCalledWith('monitoring')
    expect(screen.getByRole('radio', { name: 'Monitoring' })).toHaveFocus()
  })

  it('keeps a logged past incident closed', () => {
    renderInEnglish(
      <StatusLifecycleStepper
        kind="incident"
        current="resolved"
        target="resolved"
        onSelect={vi.fn()}
        canReopen={false}
      />
    )
    expect(screen.getByRole('radio', { name: 'Monitoring' })).toBeDisabled()
    expect(screen.getByRole('radio', { name: 'Resolved' })).toBeEnabled()
  })
})
