/**
 * Shared fixtures for the chat builders' status event tests.
 */
import type { EventData } from '@/lib/server/events/types'
import type { StatusNotice } from '../chat-status-notice'
import { STATUS_NOTICE_EVENT_TYPES } from '../chat-status-notice'
import { allOnPrimary, type SectionOrigins } from '@/lib/shared/section-links'

export { STATUS_NOTICE_EVENT_TYPES }

export const LINKS: SectionOrigins = allOnPrimary('https://acme.example.com')

/** The status section on a host of its own. */
export const STATUS_HOST_LINKS: SectionOrigins = {
  ...LINKS,
  status: 'https://status.acme.example.com',
}

export const INCIDENT_URL = 'https://acme.example.com/status/status_incident_1'

export function statusEvent(type: string): EventData {
  return {
    id: 'evt_1',
    type,
    timestamp: '2026-12-02T09:00:00.000Z',
    actor: { type: 'user' },
    data: {},
  } as unknown as EventData
}

export const NOTICE: StatusNotice = {
  tone: 'incident',
  headline: 'New incident',
  title: 'Checkout <is> slow',
  state: 'Investigating',
  impact: 'Major impact',
  update: 'We are looking into it.\nMore soon & then some.',
  services: ['Checkout', 'API'],
  window: null,
  path: '/status/status_incident_1',
}

export const MAINTENANCE_NOTICE: StatusNotice = {
  ...NOTICE,
  tone: 'maintenance',
  headline: 'Maintenance scheduled',
  state: 'Scheduled',
  impact: null,
  update: null,
  services: [],
  window: 'Dec 3, 2026, 9:00 AM to Dec 3, 2026, 11:00 AM UTC',
}
