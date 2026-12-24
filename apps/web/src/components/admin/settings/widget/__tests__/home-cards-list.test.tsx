// @vitest-environment happy-dom
import '@testing-library/jest-dom/vitest'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, screen, within } from '@testing-library/react'
import { renderInEnglish } from '@/test/english-intl'
import userEvent from '@testing-library/user-event'
import { updateWidgetConfigSchema } from '@/lib/shared/schemas/widget-settings'
import type { WidgetHomeCard } from '@/lib/shared/types/settings'

const { HomeCardsList } = await import('../home-cards-list')

afterEach(cleanup)

const cards: WidgetHomeCard[] = [
  { id: 'feedback', type: 'feedback' },
  { id: 'new-conversation', type: 'new_conversation', enabled: false },
  { id: 'link-1', type: 'link', title: 'Pricing', url: 'https://example.com/pricing' },
]

function setup(overrides: Partial<Parameters<typeof HomeCardsList>[0]> = {}) {
  const onChange = vi.fn()
  const user = userEvent.setup()
  renderInEnglish(<HomeCardsList cards={cards} onChange={onChange} {...overrides} />)
  return { onChange, user }
}

describe('HomeCardsList', () => {
  it('renders compact rows with no inline editor fields', () => {
    setup()
    expect(screen.getByText('Pricing')).toBeInTheDocument()
    expect(screen.getByText('Feedback')).toBeInTheDocument()
    expect(screen.queryByPlaceholderText('Title (default)')).toBeNull()
    expect(screen.queryByRole('textbox')).toBeNull()
  })

  it('shows a drag grip per row', () => {
    setup()
    expect(screen.getAllByRole('button', { name: /^Reorder / })).toHaveLength(3)
  })

  it('opens the editor from the row menu and saves every field of a link card', async () => {
    const { onChange, user } = setup()
    await user.click(screen.getByRole('button', { name: 'Actions for Pricing' }))
    await user.click(await screen.findByRole('menuitem', { name: 'Edit' }))

    const dialog = await screen.findByRole('dialog')
    const title = within(dialog).getByLabelText('Title')
    const subtitle = within(dialog).getByLabelText('Subtitle')
    const url = within(dialog).getByLabelText('URL')
    expect(title).toHaveValue('Pricing')
    expect(url).toHaveValue('https://example.com/pricing')
    expect(within(dialog).getByLabelText('Audience')).toBeInTheDocument()

    await user.clear(title)
    await user.type(title, 'Plans')
    await user.type(subtitle, 'Compare plans')
    await user.clear(url)
    await user.type(url, 'https://example.com/plans')
    await user.click(within(dialog).getByRole('button', { name: 'Save changes' }))

    expect(onChange).toHaveBeenCalledTimes(1)
    expect(onChange).toHaveBeenCalledWith([
      cards[0],
      cards[1],
      {
        id: 'link-1',
        type: 'link',
        title: 'Plans',
        subtitle: 'Compare plans',
        url: 'https://example.com/plans',
      },
    ])
  })

  it('stores an emptied title as unset so the default copy applies', async () => {
    const { onChange, user } = setup()
    await user.click(screen.getByRole('button', { name: 'Actions for Pricing' }))
    await user.click(await screen.findByRole('menuitem', { name: 'Edit' }))
    const dialog = await screen.findByRole('dialog')
    await user.clear(within(dialog).getByLabelText('Title'))
    await user.click(within(dialog).getByRole('button', { name: 'Save changes' }))
    const next = onChange.mock.calls[0][0] as WidgetHomeCard[]
    expect(next[2].title).toBeUndefined()
    expect(next[2].url).toBe('https://example.com/pricing')
  })

  it('offers no URL field for a built-in card', async () => {
    const { user } = setup()
    await user.click(screen.getByRole('button', { name: 'Actions for Feedback' }))
    await user.click(await screen.findByRole('menuitem', { name: 'Edit' }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).queryByLabelText('URL')).toBeNull()
    expect(within(dialog).getByLabelText('Title')).toBeInTheDocument()
  })

  it('does not change anything when the editor is cancelled', async () => {
    const { onChange, user } = setup()
    await user.click(screen.getByRole('button', { name: 'Actions for Pricing' }))
    await user.click(await screen.findByRole('menuitem', { name: 'Edit' }))
    const dialog = await screen.findByRole('dialog')
    await user.type(within(dialog).getByLabelText('Title'), 'x')
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    expect(onChange).not.toHaveBeenCalled()
  })

  it('removes a link card from the row menu and offers no remove for built-in cards', async () => {
    const { onChange, user } = setup()
    await user.click(screen.getByRole('button', { name: 'Actions for Pricing' }))
    await user.click(await screen.findByRole('menuitem', { name: 'Remove' }))
    expect(onChange).toHaveBeenCalledWith([cards[0], cards[1]])

    cleanup()
    const second = setup()
    await second.user.click(screen.getByRole('button', { name: 'Actions for Feedback' }))
    await screen.findByRole('menuitem', { name: 'Edit' })
    expect(screen.queryByRole('menuitem', { name: 'Remove' })).toBeNull()
  })

  it('shows an Off badge on a hidden built-in card and none on a shown one', () => {
    setup()
    const rows = document.querySelectorAll('[data-slot="settings-list-row"]')
    expect(within(rows[1] as HTMLElement).getByText('Off')).toBeInTheDocument()
    expect(within(rows[0] as HTMLElement).queryByText('Off')).toBeNull()
  })

  it('shows a hidden built-in card from its row menu', async () => {
    const { onChange, user } = setup()
    await user.click(screen.getByRole('button', { name: 'Actions for New conversation' }))
    await user.click(await screen.findByRole('menuitem', { name: 'Show' }))
    expect(onChange).toHaveBeenCalledWith([cards[0], { ...cards[1], enabled: true }, cards[2]])
  })

  it('hides a shown built-in card and offers no Hide on a link card', async () => {
    const { onChange, user } = setup()
    await user.click(screen.getByRole('button', { name: 'Actions for Feedback' }))
    await user.click(await screen.findByRole('menuitem', { name: 'Hide' }))
    expect(onChange).toHaveBeenCalledWith([{ ...cards[0], enabled: false }, cards[1], cards[2]])

    cleanup()
    const second = setup()
    await second.user.click(screen.getByRole('button', { name: 'Actions for Pricing' }))
    await screen.findByRole('menuitem', { name: 'Edit' })
    expect(screen.queryByRole('menuitem', { name: 'Hide' })).toBeNull()
  })

  it('keeps a new link local until the form has a valid destination', async () => {
    const { onChange, user } = setup()
    await user.click(screen.getByRole('button', { name: 'Add link card' }))
    const dialog = await screen.findByRole('dialog')
    const url = within(dialog).getByLabelText('URL')
    const save = within(dialog).getByRole('button', { name: 'Save changes' })
    expect(save).toBeDisabled()
    expect(onChange).not.toHaveBeenCalled()
    for (const value of [
      'mailto:hello@example.test',
      'https://name@example.test/path',
      'http:/example.test',
      'https://example.test/a b',
    ]) {
      await user.clear(url)
      await user.type(url, value)
      expect(save).toBeDisabled()
      expect(url).toHaveAttribute('aria-invalid', 'true')
      expect(within(dialog).getByRole('alert')).toHaveTextContent(
        'Enter a full http:// or https:// URL.'
      )
      await user.keyboard('{Enter}')
      expect(onChange).not.toHaveBeenCalled()
    }
    await user.clear(url)
    await user.type(url, ' https://example.test/new ')
    await user.click(save)
    expect(onChange).toHaveBeenCalledOnce()
    const next = onChange.mock.calls[0][0] as WidgetHomeCard[]
    expect(next.slice(0, 3)).toEqual(cards)
    expect(next[3]).toMatchObject({ type: 'link', url: 'https://example.test/new' })
    expect(updateWidgetConfigSchema.safeParse({ home: { cards: next } }).success).toBe(true)
  })

  it('discards a draft when the dialog closes', async () => {
    const { onChange, user } = setup()
    await user.click(screen.getByRole('button', { name: 'Add link card' }))
    const dialog = await screen.findByRole('dialog')
    await user.type(within(dialog).getByLabelText('URL'), 'https://example.test/discard')
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    expect(onChange).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: 'Add link card' }))
    expect(within(await screen.findByRole('dialog')).getByLabelText('URL')).toHaveValue('')
  })

  it('can fix and remove several legacy addresses in one valid save', async () => {
    const old: WidgetHomeCard[] = [
      cards[0],
      {
        id: 'help',
        type: 'link',
        title: 'Help',
        url: 'mailto:support@example.test',
        audience: 'identified',
      },
      cards[1],
      { id: 'help', type: 'link', title: 'Contact', url: 'tel:123' },
      cards[2],
    ]
    const { onChange, user } = setup({ cards: old })
    const save = screen.getByRole('button', { name: 'Save changes' })
    expect(save).toBeDisabled()
    await user.type(screen.getByRole('textbox', { name: '1. Help' }), 'https://example.test/help')
    expect(save).toBeDisabled()
    await user.click(screen.getByRole('checkbox', { name: 'Remove 2. Contact' }))
    expect(onChange).not.toHaveBeenCalled()
    await user.click(save)
    const next = onChange.mock.calls[0][0]
    expect(next).toEqual([
      cards[0],
      { ...old[1], url: 'https://example.test/help' },
      cards[1],
      cards[2],
    ])
    expect(updateWidgetConfigSchema.safeParse({ home: { cards: next } }).success).toBe(true)
  })

  it('disables adding past eight cards', () => {
    const many = Array.from({ length: 8 }, (_, i) => ({
      id: `l${i}`,
      type: 'link' as const,
      title: `L${i}`,
      url: 'https://x.test',
    }))
    setup({ cards: many })
    expect(screen.getByRole('button', { name: 'Add link card' })).toBeDisabled()
  })

  it('shows a non-default audience in the row meta', () => {
    setup({ cards: [{ id: 'f', type: 'feedback', audience: 'identified' }] })
    expect(screen.getByText(/Signed-in users only/)).toBeInTheDocument()
  })
})
