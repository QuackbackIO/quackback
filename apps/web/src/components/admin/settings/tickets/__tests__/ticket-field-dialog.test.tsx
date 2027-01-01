// @vitest-environment happy-dom
import { afterEach, expect, it } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { IntlProvider } from 'react-intl'
import { FieldDialog } from '../ticket-field-dialog'
import { ticketTypePatch } from '@/lib/shared/schemas/ticket-settings'

afterEach(cleanup)

it('sends an explicit rename only for the row edited', async () => {
  let submitted: unknown
  render(
    <IntlProvider locale="en">
      <FieldDialog
        open
        onOpenChange={() => {}}
        internal={false}
        existingKeys={['tree']}
        field={{
          key: 'tree',
          label: 'Tree',
          type: 'select',
          order: 0,
          required: false,
          visibleToCustomer: true,
          options: ['Oak', 'Elm'],
          optionAliases: { Pine: 'Elm' },
        }}
        onSubmit={(field) => {
          submitted = field
        }}
      />
    </IntlProvider>
  )
  const row = await screen.findByDisplayValue('Oak')
  fireEvent.change(row, { target: { value: 'Pine' } })
  fireEvent.click(screen.getByText('Save field'))
  expect(screen.getByText('That name is already in use')).toBeInTheDocument()
  fireEvent.change(row, { target: { value: 'Birch' } })
  fireEvent.click(screen.getByText('Save field'))
  expect(ticketTypePatch.parse({ fields: [submitted] }).fields).toMatchObject([
    { options: ['Birch', 'Elm'], optionRenames: [{ from: 'Oak', to: 'Birch' }] },
  ])
})
