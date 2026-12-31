// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { IntlProvider } from 'react-intl'
import userEvent from '@testing-library/user-event'
import { renderInEnglish } from '@/test/english-intl'
import de from '@/locales/de.json'
import ar from '@/locales/ar.json'
import { PolicyDial, PolicyDefaultSelect } from '../policy-dial'

describe('PolicyDial', () => {
  it('labels the three policies Allow, Ask and Never', async () => {
    const onChange = vi.fn()
    renderInEnglish(<PolicyDial value="approval" onChange={onChange} labelledBy="extend_trial" />)
    expect(screen.getByRole('radiogroup', { name: 'extend_trial' })).toBeInTheDocument()
    expect(screen.getByRole('radio', { name: 'Allow' })).toHaveAttribute('aria-checked', 'false')
    expect(screen.getByRole('radio', { name: 'Ask' })).toHaveAttribute('aria-checked', 'true')
    await userEvent.click(screen.getByRole('radio', { name: 'Never' }))
    expect(onChange).toHaveBeenCalledWith('never')
  })

  it('stores Allow as the always policy', async () => {
    const onChange = vi.fn()
    renderInEnglish(<PolicyDial value="never" onChange={onChange} />)
    await userEvent.click(screen.getByRole('radio', { name: 'Allow' }))
    expect(onChange).toHaveBeenCalledWith('always')
  })

  it('words the policies and the group label in the page language', () => {
    render(
      <IntlProvider locale="de" messages={de}>
        <PolicyDial value="approval" onChange={vi.fn()} />
      </IntlProvider>
    )
    expect(screen.getByRole('radiogroup', { name: 'Berechtigung' })).toBeInTheDocument()
    expect(screen.getByRole('radio', { name: 'Nachfragen' })).toHaveAttribute(
      'aria-checked',
      'true'
    )
    expect(screen.getByRole('radio', { name: 'Erlauben' })).toBeInTheDocument()
    expect(screen.getByRole('radio', { name: 'Nie' })).toBeInTheDocument()
  })

  it('names the group default in the page language', () => {
    render(
      <IntlProvider locale="ar" messages={ar}>
        <PolicyDefaultSelect value="always" onChange={vi.fn()} />
      </IntlProvider>
    )
    expect(screen.getByRole('button')).toHaveTextContent('السماح')
  })
})
