// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { createIntl, IntlProvider } from 'react-intl'
import de from '@/locales/de.json'
import ar from '@/locales/ar.json'
import type { Webhook } from '@/lib/shared/types'
import { WEBHOOK_EVENT_CONFIG } from '@/lib/shared/webhook-events'
import { webhookEventLabel } from '../webhook-event-words'
import { webhookEventDescription } from '../webhook-event-descriptions'

vi.mock('@/components/admin/upgrade', () => ({ UpgradeModal: () => null }))
vi.mock('../create-webhook-dialog', () => ({ CreateWebhookDialog: () => null }))
vi.mock('../edit-webhook-dialog', () => ({ EditWebhookDialog: () => null }))
vi.mock('../delete-webhook-dialog', () => ({ DeleteWebhookDialog: () => null }))

const { WebhooksSettings } = await import('../webhooks-settings')

afterEach(cleanup)

const failing = {
  id: 'webhook_1',
  url: 'https://example.com/hook',
  events: ['post.created', 'comment.created'],
  boardIds: null,
  status: 'active',
  failureCount: 3,
  lastError: null,
  lastTriggeredAt: null,
  createdAt: new Date(),
  updatedAt: new Date(),
  createdById: 'principal_1',
} as unknown as Webhook

describe('webhooks in the teammate language', () => {
  it('words the card, the failure count and the events in German', () => {
    render(
      <IntlProvider locale="de" messages={de}>
        <WebhooksSettings webhooks={[failing]} entitled />
      </IntlProvider>
    )
    expect(screen.getByText('Webhooks')).toBeTruthy()
    expect(
      screen.getByText('Erhalte einen HTTP-POST, wenn in deinem Workspace etwas passiert.')
    ).toBeTruthy()
    expect(screen.getByText('3 Fehler in Folge')).toBeTruthy()
    expect(screen.getByText(/Neuer Beitrag, Neuer Kommentar/)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Neuer Webhook' })).toBeTruthy()
  })

  it('has a name and a description for every event the API offers, in every language', () => {
    for (const [locale, messages] of [
      ['de', de],
      ['ar', ar],
    ] as const) {
      const intl = createIntl({ locale, messages })
      for (const event of WEBHOOK_EVENT_CONFIG) {
        expect(webhookEventLabel(intl, event.id), event.id).not.toBe(event.id)
        expect(webhookEventLabel(intl, event.id), event.id).not.toBe(event.label)
        expect(webhookEventDescription(intl, event.id), event.id).toBeTruthy()
      }
    }
  })

  it('keeps the API English for English teammates, without the em dash', () => {
    const intl = createIntl({ locale: 'en', messages: {} })
    for (const event of WEBHOOK_EVENT_CONFIG) {
      expect(webhookEventLabel(intl, event.id)).toBe(event.label)
      expect(webhookEventDescription(intl, event.id)).toBe(event.description.replace(' — ', ', '))
    }
  })
})
