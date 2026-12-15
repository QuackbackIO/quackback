// @vitest-environment happy-dom
import { expect, it } from 'vitest'
import { fireEvent, screen } from '@testing-library/react'
import { renderInEnglish as render } from '@/test/english-intl'
import { CustomerSection, visibleAttributes } from '../customer-fields'

it('shows five values, expands the remainder, and hides metadata without a definition', () => {
  const attributes = Object.fromEntries(Array.from({ length: 6 }, (_, i) => ['k' + i, 'v' + i]))
  const rows = visibleAttributes(
    { ...attributes, _fieldSources: 'hidden', unmapped: 'private' },
    Object.keys(attributes).map((key) => ({ key, label: key }))
  )
  render(<CustomerSection title="Company" rows={rows} />)
  expect(screen.getByText('v4')).toBeVisible()
  expect(screen.queryByText('v5')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Show all' }))
  expect(screen.getByText('v5')).toBeVisible()
  expect(screen.queryByText('private')).toBeNull()
  expect(screen.queryByText('hidden')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Show less' }))
  expect(screen.queryByText('v5')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Company' }))
  expect(screen.queryByText('v0')).toBeNull()
})
