// @vitest-environment happy-dom
/**
 * The status page events are selectable in every chat integration's event
 * list, in the viewer's language, and are exactly the events the chat
 * builders post.
 */
import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react'
import { IntlProvider } from 'react-intl'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import en from '@/locales/en.json'
import fr from '@/locales/fr.json'
import { STATUS_NOTICE_EVENT_TYPES } from '@/lib/server/integrations/chat-status-notice'

const mutate = vi.hoisted(() => vi.fn())
vi.mock('@/lib/client/mutations', () => ({
  useUpdateIntegration: () => ({ mutate, isPending: false, isError: false, error: null }),
}))

import { MONITOR_ALERT_ROWS, STATUS_EVENT_ROWS, useStatusEventConfigs } from '../status-events'
import { NtfyConfig } from '@/integrations/ntfy/ui/ntfy-config'

function inLocale(locale: string, messages: Record<string, string>) {
  return ({ children }: { children: ReactNode }) => (
    <IntlProvider locale={locale} messages={messages}>
      {children}
    </IntlProvider>
  )
}

afterEach(cleanup)
beforeEach(() => mutate.mockReset())

describe('status events in the chat integrations', () => {
  it('offers exactly the events the chat builders post', () => {
    expect(STATUS_EVENT_ROWS.map((row) => row.id)).toEqual([...STATUS_NOTICE_EVENT_TYPES])
  })

  it('offers Down alerts and Up alerts as their own choices, after the public events', () => {
    expect(MONITOR_ALERT_ROWS.map((row) => row.id)).toEqual([
      'status.monitor_down',
      'status.monitor_up',
    ])
    const { result } = renderHook(() => useStatusEventConfigs(), {
      wrapper: inLocale('en', en),
    })
    expect(result.current.slice(-2).map((row) => row.label)).toEqual(['Down alerts', 'Up alerts'])
  })

  it('groups them under Status, in English', () => {
    const { result } = renderHook(() => useStatusEventConfigs(), {
      wrapper: inLocale('en', en),
    })
    expect(result.current.map((row) => row.group)).toEqual(
      [...STATUS_NOTICE_EVENT_TYPES, ...MONITOR_ALERT_ROWS].map(() => 'Status')
    )
    expect(result.current[0]).toEqual({
      id: 'status.incident_created',
      label: 'Incident posted',
      shortLabel: 'Incident',
      description: 'When an incident is posted on the status page',
      group: 'Status',
    })
  })

  it("labels them in the viewer's language", () => {
    const { result } = renderHook(() => useStatusEventConfigs(), {
      wrapper: inLocale('fr', fr),
    })
    expect(result.current[0]).toMatchObject({ label: 'Incident publié', group: 'Statut' })
  })

  it('lists them in the ntfy event list and saves a toggled one as a mapping', () => {
    render(<NtfyConfig integrationId="integration_1" initialEventMappings={[]} enabled />, {
      wrapper: inLocale('en', en),
    })
    for (const label of [
      'Incident posted',
      'Incident updated',
      'Maintenance scheduled',
      'Maintenance started',
      'Maintenance completed',
      'Service status changed',
    ]) {
      expect(screen.getByText(label)).toBeInTheDocument()
    }

    fireEvent.click(screen.getByRole('button', { name: 'Status' }))
    expect(mutate).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('switch', { name: 'Incident posted' }))

    const { eventMappings } = mutate.mock.calls[0][0] as {
      eventMappings: { eventType: string; enabled: boolean }[]
    }
    expect(eventMappings).toContainEqual({ eventType: 'status.incident_created', enabled: true })
    expect(eventMappings).toContainEqual({ eventType: 'status.component_changed', enabled: false })
  })
})
