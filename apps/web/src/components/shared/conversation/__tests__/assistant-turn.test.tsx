// @vitest-environment happy-dom
/**
 * Citation dots retain public/internal styling and show source details and
 * freshness in a viewport-aware tooltip on hover.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render as renderRTL, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { IntlProvider } from 'react-intl'
import { AssistantAnswer, AssistantSourcesTrace, type RenderableCitation } from '../assistant-turn'
import type { ConversationMessageCitation } from '@/lib/shared/conversation/types'
import en from '@/locales/en.json'
import de from '@/locales/de.json'

afterEach(cleanup)

function render(ui: React.ReactNode) {
  return renderRTL(ui, {
    wrapper: ({ children }) => (
      <IntlProvider locale="en" messages={en}>
        {children}
      </IntlProvider>
    ),
  })
}

const publicCitation: ConversationMessageCitation = {
  type: 'article',
  id: 'article_1',
  title: 'Resetting your password',
  url: 'https://help.example.com/reset',
}

// `internal` is render-path-only (never on the persisted ConversationMessageCitation —
// see conversation/types.ts), so an internal-sourced fixture is typed as the
// component's own RenderableCitation superset, exactly like a live CopilotCitation
// or AssistantCitation would be at render time.
const internalCitation: RenderableCitation = {
  type: 'snippet',
  id: 'snippet_1',
  title: 'Refund policy (internal)',
  url: '',
  internal: true,
}

describe('<AssistantAnswer> citations', () => {
  it.each(['[1]', '[ 1]', '[1 ]', '[1\n]'])(
    'uses the supplied article for saved and streaming replies with a %s definition',
    async (label) => {
      const user = userEvent.setup()
      const open = vi.fn()
      const text =
        'Reset it [1]. Check your inbox [1].\n\n' + label + ': https://example.invalid/unverified'
      const { container, rerender } = render(<AssistantAnswer text={text} citations={[]} caret />)
      expect(container.querySelector('a')).toBeNull()
      rerender(<AssistantAnswer text={text} citations={[publicCitation]} />)
      const links = screen.getAllByRole('link')
      expect(links).toHaveLength(2)
      for (const link of links) {
        expect(link).toHaveAttribute('href', publicCitation.url)
        expect(link).toHaveAttribute('target', '_blank')
        expect(link).toHaveAttribute('rel', 'noreferrer')
      }
      rerender(<AssistantAnswer text={text} citations={[publicCitation]} onCitationOpen={open} />)
      const buttons = screen.getAllByRole('button', { name: 'Source 1: Resetting your password' })
      expect(buttons).toHaveLength(2)
      for (const button of buttons) await user.click(button)
      expect(open.mock.calls).toEqual([[publicCitation], [publicCitation]])
      expect(container.querySelector('a')).toBeNull()
    }
  )

  it('omits a redundant reference line and keeps the ordinary Markdown link', () => {
    const text =
      'Use [Orders](/orders) [1].\n\n[1]: [Resetting your password](/hc/en/articles/2-reset)'
    const { container } = render(<AssistantAnswer text={text} citations={[publicCitation]} />)
    const orders = screen.getByRole('link', { name: 'Orders' })
    expect(orders).toHaveAttribute('href', '/orders')
    expect(orders).toHaveAttribute('target', '_blank')
    expect(orders).toHaveAttribute('rel', 'noopener noreferrer')
    expect(screen.getAllByRole('link')).toHaveLength(2)
    expect(container.querySelectorAll('a[aria-label]')).toHaveLength(1)
    expect(container.querySelector('a[href^="/hc/"]')).toBeNull()
  })

  it.each([
    '[[1]](/other)',
    '[\\[1\\]](/other)',
    '[&#91;1&#93;](/other)',
    '[**[1]**](/other)',
    '[**&#91;1&#93;**](/other)',
    '[[1] ](/other)',
  ])('uses the supplied article for %s', (link) => {
    const text = 'See ' + link + ' and [Chapter [1]](/book).'
    render(<AssistantAnswer text={text} citations={[publicCitation]} />)
    expect(screen.getByRole('link', { name: 'Source 1: Resetting your password' })).toHaveAttribute(
      'href',
      publicCitation.url
    )
    expect(screen.getByRole('link', { name: 'Chapter [1]' })).toHaveAttribute('href', '/book')
  })

  it.each([
    '[ 1 ]',
    '[1][]',
    '[1][ 1 ]',
    '[1][\n1]',
    '[ 1 ][1]',
    '[[1]](/another)',
    '[*1*][1]',
    '[**1**][1]',
    '[`1`][1]',
    '[_1_][ 1 ]',
    '[~~1~~][1]',
    '[***1***][1]',
  ])('uses the supplied source for %s in an earlier reply', (marker) => {
    const text = 'Reset ' + marker + '.\n\n[ 1 ]: /other'
    const { rerender } = render(<AssistantAnswer text={text} citations={[]} />)
    expect(screen.queryByRole('link')).toBeNull()
    rerender(<AssistantAnswer text={text} citations={[publicCitation]} />)
    expect(screen.getByRole('link', { name: 'Source 1: Resetting your password' })).toHaveAttribute(
      'href',
      publicCitation.url
    )
  })

  it('leaves non-ASCII source numbers as text without a link', () => {
    const text = 'See [１], [١][] and [[１]](/other).\n\n[１]: /other\n[١]: /other'
    const { container } = render(<AssistantAnswer text={text} citations={[publicCitation]} />)
    expect(screen.queryByRole('link')).toBeNull()
    expect(container).toHaveTextContent('See [１], [١] and [１].')
  })

  it('keeps formatted ordinary links alongside a formatted source number', () => {
    const text = 'Read [Chapter *1*][1] or [**2**](/two). Save [*1*][1].\n\n[1]: /one'
    render(<AssistantAnswer text={text} citations={[publicCitation]} />)
    expect(screen.getByRole('link', { name: 'Chapter 1' })).toHaveAttribute('href', '/one')
    expect(screen.getByRole('link', { name: '2' })).toHaveAttribute('href', '/two')
    expect(screen.getByRole('link', { name: 'Source 1: Resetting your password' })).toHaveAttribute(
      'href',
      publicCitation.url
    )
  })

  it('keeps a numbered definition used by an ordinary named link', () => {
    render(<AssistantAnswer text={'See [the guide][1].\n\n[1]: /guide'} citations={[]} />)
    expect(screen.getByRole('link', { name: 'the guide' })).toHaveAttribute('href', '/guide')
  })

  it.each(['[1]', '[ 1 ]', '[1\n]'])(
    'keeps a named link to %s and a source marker separate',
    (label) => {
      const text =
        'See [a guide][ 1 ] and [another][ ref-1 ]. Save [1].\n\n[ ref-1 ]: /other\n' +
        label +
        ': /guide'
      render(<AssistantAnswer text={text} citations={[publicCitation]} />)
      expect(screen.getByRole('link', { name: 'a guide' })).toHaveAttribute('href', '/guide')
      expect(screen.getByRole('link', { name: 'another' })).toHaveAttribute('href', '/other')
      expect(
        screen.getByRole('link', { name: 'Source 1: Resetting your password' })
      ).toHaveAttribute('href', publicCitation.url)
    }
  )

  it('renders a non-internal citation exactly as before: no amber classes, no lock badge', () => {
    const { container } = render(
      <AssistantAnswer text="Reset it here [1]." citations={[publicCitation]} />
    )

    const dot = container.querySelector('a[aria-label="Source 1: Resetting your password"]')
    expect(dot).not.toBeNull()
    expect(dot?.className).not.toMatch(/amber/)
    // No lock badge anywhere near the dot (the internal-only corner glyph).
    expect(container.querySelector('.bg-amber-500')).not.toBeInTheDocument()
  })

  it('gives an internal citation the amber tint + lock badge on the pill', () => {
    const { container } = render(
      <AssistantAnswer text="Refunds go here [1]." citations={[internalCitation]} />
    )

    const dot = container.querySelector(
      'span[aria-label="Internal source 1: Refund policy (internal)"]'
    )
    expect(dot).not.toBeNull()
    expect(dot?.className).toMatch(/amber/)
    expect(container.querySelector('.bg-amber-500')).toBeInTheDocument()
  })

  it("shows an 'Internal' hovercard tag instead of a URL host when an internal citation has no url", async () => {
    render(<AssistantAnswer text="Refunds go here [1]." citations={[internalCitation]} />)

    await userEvent.hover(screen.getByLabelText('Internal source 1: Refund policy (internal)'))
    expect(await screen.findByText('Internal')).toBeInTheDocument()
  })

  it('keeps showing the URL host in the hovercard for a public (non-internal) citation', async () => {
    render(<AssistantAnswer text="Reset it here [1]." citations={[publicCitation]} />)

    await userEvent.hover(screen.getByLabelText('Source 1: Resetting your password'))
    expect(await screen.findByText('help.example.com')).toBeInTheDocument()
    expect(screen.queryByText('Internal')).not.toBeInTheDocument()
  })

  it('an internal citation that DOES carry a url still shows the host, not the Internal tag', async () => {
    const internalWithUrl: RenderableCitation = {
      ...internalCitation,
      url: 'https://internal.example.com/doc',
    }
    render(<AssistantAnswer text="See here [1]." citations={[internalWithUrl]} />)

    await userEvent.hover(screen.getByLabelText('Internal source 1: Refund policy (internal)'))
    expect(await screen.findByText('internal.example.com')).toBeInTheDocument()
    expect(screen.queryByText('Internal')).not.toBeInTheDocument()
  })
})

describe('<AssistantAnswer> hovercard freshness line', () => {
  const EIGHT_DAYS_AGO = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000).toISOString()

  it('renders "Updated … ago" when the citation carries updatedAt', async () => {
    const cited: RenderableCitation = { ...publicCitation, updatedAt: EIGHT_DAYS_AGO }
    render(<AssistantAnswer text="Reset it here [1]." citations={[cited]} />)

    await userEvent.hover(screen.getByLabelText(/source 1:/i))
    expect(await screen.findByText('Updated 8 days ago')).toBeInTheDocument()
  })

  it('renders no freshness line when updatedAt is absent', async () => {
    render(<AssistantAnswer text="Reset it here [1]." citations={[publicCitation]} />)

    await userEvent.hover(screen.getByLabelText(/source 1:/i))
    expect(await screen.findByText('help.example.com')).toBeInTheDocument()
    expect(screen.queryByText(/Updated/)).not.toBeInTheDocument()
  })

  it('renders no freshness line for an unparseable updatedAt', async () => {
    const cited: RenderableCitation = { ...publicCitation, updatedAt: 'not-a-date' }
    render(<AssistantAnswer text="Reset it here [1]." citations={[cited]} />)

    await userEvent.hover(screen.getByLabelText(/source 1:/i))
    expect(await screen.findByText('help.example.com')).toBeInTheDocument()
    expect(screen.queryByText(/Updated/)).not.toBeInTheDocument()
  })

  it('still shows the freshness line alongside the Internal tag on an internal citation', async () => {
    const cited: RenderableCitation = { ...internalCitation, updatedAt: EIGHT_DAYS_AGO }
    render(<AssistantAnswer text="Refunds go here [1]." citations={[cited]} />)

    await userEvent.hover(screen.getByLabelText('Internal source 1: Refund policy (internal)'))
    expect(await screen.findByText('Internal')).toBeInTheDocument()
    expect(await screen.findByText('Updated 8 days ago')).toBeInTheDocument()
  })
})

describe('citation localization', () => {
  it('localizes accessible public and internal source labels', () => {
    renderRTL(
      <IntlProvider locale="de" messages={de}>
        <AssistantAnswer text="Read [1] and [2]." citations={[publicCitation, internalCitation]} />
      </IntlProvider>
    )
    expect(
      screen.getByRole('link', { name: 'Quelle 1: Resetting your password' })
    ).toBeInTheDocument()
    expect(screen.getByLabelText('Interne Quelle 2: Refund policy (internal)')).toBeInTheDocument()
    expect(screen.queryByLabelText('Source 1: Resetting your password')).not.toBeInTheDocument()
  })

  it('uses the same locale for source freshness and the internal tag', async () => {
    const cited = {
      ...internalCitation,
      updatedAt: new Date(Date.now() - 8 * 86400000).toISOString(),
    }
    renderRTL(
      <IntlProvider locale="de" messages={de}>
        <AssistantAnswer text="Read [1]." citations={[cited]} />
      </IntlProvider>
    )
    await userEvent.hover(screen.getByLabelText('Interne Quelle 1: Refund policy (internal)'))
    expect(await screen.findByText('Intern')).toBeInTheDocument()
    expect(await screen.findByText('Aktualisiert vor 8 Tagen')).toBeInTheDocument()
    expect(screen.queryByText(/Updated|days ago/)).not.toBeInTheDocument()
  })

  it('localizes the knowledge trace and exposes its expanded state', async () => {
    renderRTL(
      <IntlProvider locale="de" messages={de}>
        <AssistantSourcesTrace citations={[publicCitation]} />
      </IntlProvider>
    )
    const trigger = screen.getByRole('button', {
      name: 'Wissensdatenbank durchsucht · 1 Quelle',
    })
    expect(trigger).toHaveAttribute('aria-expanded', 'false')
    await userEvent.click(trigger)
    expect(trigger).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByRole('link', { name: /Resetting your password/ })).toHaveAttribute(
      'href',
      publicCitation.url
    )
  })
})
