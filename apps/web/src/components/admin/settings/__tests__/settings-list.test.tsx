// @vitest-environment happy-dom
import '@testing-library/jest-dom/vitest'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { renderToString } from 'react-dom/server'

vi.mock('@tanstack/react-router', () => ({
  Link: ({
    children,
    to,
    className,
    ...rest
  }: {
    children: React.ReactNode
    to: string
    className?: string
  }) => (
    <a href={to} className={className} {...rest}>
      {children}
    </a>
  ),
}))

import { Switch } from '@/components/ui/switch'
import { RowActions, RowDot, RowIcon, SettingsList, SettingsListRow } from '../settings-list'

afterEach(cleanup)

describe('SettingsListRow', () => {
  it('renders title, meta, badges and trailing content', () => {
    render(
      <SettingsList>
        <SettingsListRow
          title="Bug"
          meta="12 posts"
          badges={<span>Needs attention</span>}
          trailing={<span>42</span>}
        />
      </SettingsList>
    )
    expect(screen.getByText('Bug')).toBeTruthy()
    expect(screen.getByText('12 posts')).toBeTruthy()
    expect(screen.getByText('Needs attention')).toBeTruthy()
    expect(screen.getByText('42')).toBeTruthy()
  })

  it('wraps a long title on a phone, with the badges dropping under it, and cuts it only from sm up', () => {
    render(
      <SettingsList>
        <SettingsListRow
          title="Acme Corp <hello@oldbrand.example>"
          badges={<span>Needs attention</span>}
          trailing={<button>Send test</button>}
        />
      </SettingsList>
    )
    const title = screen.getByText('Acme Corp <hello@oldbrand.example>')
    const classes = title.className.split(' ')
    // Cut to one line only where there is room for what identifies the row.
    expect(classes).not.toContain('truncate')
    expect(classes).toContain('sm:truncate')
    expect(classes).toContain('wrap-anywhere')
    const line = title.parentElement!.className.split(' ')
    expect(line).toContain('flex-wrap')
    expect(line).toContain('sm:flex-nowrap')
  })

  it('is 52px with a meta line and 44px without', () => {
    render(
      <SettingsList>
        <SettingsListRow title="Two" meta="meta" />
        <SettingsListRow title="One" />
      </SettingsList>
    )
    const rows = document.querySelectorAll('[data-slot="settings-list-row"]')
    expect(rows[0].className).toContain('min-h-[52px]')
    expect(rows[1].className).toContain('min-h-[44px]')
  })

  it('a row with `to` is a whole-row link with a chevron and no menu', () => {
    render(
      <SettingsList>
        <SettingsListRow
          title="Email"
          to="/admin/settings/email"
          actions={[{ label: 'Edit', onSelect: () => {} }]}
        />
      </SettingsList>
    )
    const link = screen.getByRole('link', { name: /Email/ })
    expect(link.getAttribute('href')).toBe('/admin/settings/email')
    expect(link.querySelector('[data-slot="settings-list-chevron"]')).toBeTruthy()
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('calls onClick for a clickable row', () => {
    const onClick = vi.fn()
    render(
      <SettingsList>
        <SettingsListRow title="Pick me" onClick={onClick} />
      </SettingsList>
    )
    fireEvent.click(screen.getByText('Pick me'))
    expect(onClick).toHaveBeenCalledTimes(1)
  })

  it('a clickable row is a button', () => {
    render(
      <SettingsList>
        <SettingsListRow title="Pick me" onClick={() => {}} />
      </SettingsList>
    )
    expect(screen.getByRole('button', { name: 'Pick me' })).toBeTruthy()
  })

  it('clicks inside leading, grip and trailing do not trigger the row onClick', () => {
    const onClick = vi.fn()
    const onToggle = vi.fn()
    render(
      <SettingsList>
        <SettingsListRow
          title="Row"
          onClick={onClick}
          leading={<span>lead</span>}
          grip={<span>grip</span>}
          trailing={<Switch aria-label="Enabled" onCheckedChange={onToggle} />}
        />
      </SettingsList>
    )
    fireEvent.click(screen.getByRole('switch', { name: 'Enabled' }))
    expect(onToggle).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByText('lead'))
    fireEvent.click(screen.getByText('grip'))
    expect(onClick).not.toHaveBeenCalled()
    fireEvent.click(screen.getByText('Row'))
    expect(onClick).toHaveBeenCalledTimes(1)
  })

  it('falls back to a plain Actions label when the title is not a string', () => {
    render(
      <SettingsList>
        <SettingsListRow title={<b>Bold</b>} actions={[{ label: 'Edit', onSelect: () => {} }]} />
      </SettingsList>
    )
    expect(screen.getByRole('button', { name: 'Actions' })).toBeTruthy()
  })

  it('renders leading and grip slots', () => {
    render(
      <SettingsList>
        <SettingsListRow title="T" grip={<span>grip</span>} leading={<RowDot color="#ff0000" />} />
      </SettingsList>
    )
    expect(screen.getByText('grip')).toBeTruthy()
    expect(document.querySelector('[data-slot="row-dot"]')?.getAttribute('style')).toContain(
      '#ff0000'
    )
  })

  it('RowIcon renders its icon in a 32px tile', () => {
    render(<RowIcon icon={(p) => <svg data-testid="ic" {...p} />} />)
    const tile = screen.getByTestId('ic').parentElement
    expect(tile?.className).toContain('size-8')
  })
})

describe('RowActions', () => {
  it('enables the first menu click only after the trigger is hydrated', async () => {
    const user = userEvent.setup()
    const onSelect = vi.fn()
    const actions = <RowActions label="Key" items={[{ label: 'Revoke', onSelect }]} />
    const container = document.createElement('div')
    container.innerHTML = renderToString(actions)
    const placeholder = container.querySelector('button')
    expect(placeholder).toBeDisabled()
    expect(placeholder).toHaveAttribute('aria-label', 'Actions for Key')
    expect(placeholder).toHaveAttribute('aria-haspopup', 'menu')

    const onRecoverableError = vi.fn()
    document.body.append(container)
    render(actions, { container, hydrate: true, onRecoverableError })
    expect(onRecoverableError).not.toHaveBeenCalled()
    const trigger = screen.getByRole('button', { name: 'Actions for Key' })
    expect(trigger).toBeEnabled()
    await user.click(trigger)
    await user.click(await screen.findByRole('menuitem', { name: 'Revoke' }))
    expect(onSelect).toHaveBeenCalledTimes(1)
  })

  it('labels the trigger and runs onSelect for the chosen item', async () => {
    const user = userEvent.setup()
    const onEdit = vi.fn()
    const onDelete = vi.fn()
    render(
      <RowActions
        label="Bug"
        items={[
          { label: 'Edit', onSelect: onEdit },
          { label: 'Delete', onSelect: onDelete, destructive: true },
        ]}
      />
    )
    await user.click(screen.getByRole('button', { name: 'Actions for Bug' }))
    await user.click(screen.getByRole('menuitem', { name: 'Edit' }))
    expect(onEdit).toHaveBeenCalledTimes(1)
    expect(onDelete).not.toHaveBeenCalled()
  })

  it('styles a destructive item as destructive', async () => {
    const user = userEvent.setup()
    render(
      <RowActions
        label="Bug"
        items={[
          { label: 'Edit', onSelect: () => {} },
          { label: 'Delete', onSelect: () => {}, destructive: true },
        ]}
      />
    )
    await user.click(screen.getByRole('button', { name: 'Actions for Bug' }))
    expect(screen.getByRole('menuitem', { name: 'Delete' }).getAttribute('data-variant')).toBe(
      'destructive'
    )
    expect(screen.getByRole('menuitem', { name: 'Edit' }).getAttribute('data-variant')).toBe(
      'default'
    )
  })

  it('does not run a disabled item', async () => {
    const user = userEvent.setup()
    const onSelect = vi.fn()
    render(<RowActions label="Bug" items={[{ label: 'Edit', onSelect, disabled: true }]} />)
    await user.click(screen.getByRole('button', { name: 'Actions for Bug' }))
    await user.click(screen.getByRole('menuitem', { name: 'Edit' }))
    expect(onSelect).not.toHaveBeenCalled()
  })

  it('shows the reason under a disabled item', async () => {
    const user = userEvent.setup()
    render(
      <RowActions
        label="Bug"
        items={[{ label: 'Delete', onSelect: () => {}, disabled: true, hint: 'Keep one status' }]}
      />
    )
    await user.click(screen.getByRole('button', { name: 'Actions for Bug' }))
    expect(screen.getByRole('menuitem', { name: /Delete/ }).getAttribute('aria-disabled')).toBe(
      'true'
    )
    expect(screen.getByText('Keep one status')).toBeTruthy()
  })

  it('a row with actions renders the menu trigger', () => {
    render(
      <SettingsList>
        <SettingsListRow title="Bug" actions={[{ label: 'Edit', onSelect: () => {} }]} />
      </SettingsList>
    )
    expect(screen.getByRole('button', { name: 'Actions for Bug' })).toBeTruthy()
  })
})

describe('SettingsListRow meta', () => {
  it('cuts long meta to one line by default and wraps it when asked', () => {
    render(
      <SettingsList>
        <SettingsListRow title="a" meta="one line" />
        <SettingsListRow title="b" meta="a whole sentence" wrapMeta />
      </SettingsList>
    )
    expect(screen.getByText('one line')).toHaveClass('truncate')
    expect(screen.getByText('a whole sentence')).not.toHaveClass('truncate')
  })

  it('breaks a long wrapped meta anywhere, so a hostname never runs under the controls', () => {
    render(
      <SettingsList>
        <SettingsListRow title="b" meta="help.a-very-long-hostname.example.com" wrapMeta />
      </SettingsList>
    )
    expect(screen.getByText('help.a-very-long-hostname.example.com')).toHaveClass('wrap-anywhere')
  })

  it('puts the trailing controls under the text on a phone only when asked', () => {
    render(
      <SettingsList>
        <SettingsListRow title="a" trailing={<button type="button">One</button>} />
        <SettingsListRow
          title="b"
          stackTrailing
          trailing={
            <>
              <button type="button">Two</button>
              <button type="button">Three</button>
            </>
          }
        />
      </SettingsList>
    )
    const rowOf = (name: string) =>
      screen.getByRole('button', { name }).closest('[data-slot="settings-list-row"]')!
    const trailingOf = (name: string) => screen.getByRole('button', { name }).parentElement!
    expect(rowOf('One')).not.toHaveClass('max-sm:flex-wrap')
    expect(trailingOf('One')).not.toHaveClass('max-sm:basis-full')
    expect(rowOf('Two')).toHaveClass('max-sm:flex-wrap')
    expect(trailingOf('Two')).toHaveClass('max-sm:basis-full')
  })
})
