// @vitest-environment happy-dom
import { act, cleanup, render, screen } from '@testing-library/react'
import { IntlProvider } from 'react-intl'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/client/hooks/use-root-context', () => ({
  useCloudEnabled: () => true,
  useSessionContext: () => null,
}))

import { CloudQuackbackWidget, useHelpUnread } from '../cloud-quackback-widget'

afterEach(() => {
  cleanup()
  delete (window as { Quackback?: unknown }).Quackback
})

it('starts the help launcher in the team member language', () => {
  render(
    <IntlProvider locale="de" messages={{}}>
      <CloudQuackbackWidget />
    </IntlProvider>
  )
  const queue = (window.Quackback as unknown as { q: unknown[][] }).q
  expect(queue).toContainEqual(['init', { locale: 'de' }])
})

describe('unread replies from our support', () => {
  function Probe() {
    return <p>unread {useHelpUnread()}</p>
  }

  function mountWidget() {
    const view = render(
      <IntlProvider locale="en" messages={{}}>
        <CloudQuackbackWidget />
        <Probe />
      </IntlProvider>
    )
    // The pre-load stub queues the subscription; the SDK replays it on load.
    const queue = (window.Quackback as unknown as { q: unknown[][] }).q
    const on = queue.find((args) => args[0] === 'on' && args[1] === 'unread')
    expect(on).toBeTruthy()
    const handler = on![2] as (e: Record<string, number>) => void
    return { view, queue, handler }
  }

  it('counts the replies the widget reports, and clears when they are read', () => {
    const { handler } = mountWidget()
    expect(screen.getByText('unread 0')).toBeTruthy()

    act(() => handler({ count: 2, messages: 2, changelog: 0, tickets: 0 }))
    expect(screen.getByText('unread 2')).toBeTruthy()

    act(() => handler({ count: 0, messages: 0, changelog: 0, tickets: 0 }))
    expect(screen.getByText('unread 0')).toBeTruthy()
  })

  it('leaves out unread changelog entries', () => {
    const { handler } = mountWidget()
    act(() => handler({ count: 3, messages: 0, changelog: 3, tickets: 0 }))
    expect(screen.getByText('unread 0')).toBeTruthy()
  })

  it('stops listening on unmount, with the same handler', () => {
    const { view, queue, handler } = mountWidget()
    view.unmount()
    expect(queue).toContainEqual(['off', 'unread', handler])
  })
})
