/**
 * POST /api/v1/status/incidents/:incidentId/updates and its "Notify
 * subscribers" choice: a caller's choice reaches the domain as given, and a
 * caller that sends none leaves the default (on for the update that resolves
 * an emailed incident) to the domain.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mockWithApiKeyAuth = vi.fn()
const mockPostIncidentUpdate = vi.fn()

vi.mock('@tanstack/react-router', () => ({
  createFileRoute: vi.fn(() => (opts: unknown) => ({ options: opts })),
}))
vi.mock('@/lib/server/domains/api/auth', () => ({
  withApiKeyAuth: (...args: unknown[]) => mockWithApiKeyAuth(...args),
}))
vi.mock('@/lib/server/domains/status', () => ({
  postIncidentUpdate: (...args: unknown[]) => mockPostIncidentUpdate(...args),
}))
vi.mock('../-serialize', () => ({ serializeIncidentDetails: (i: unknown) => i }))

import { Route } from '../incidents/$incidentId.updates'

type Handlers = {
  POST: (args: { request: Request; params: { incidentId: string } }) => Promise<Response>
}
const { POST } = (Route as unknown as { options: { server: { handlers: Handlers } } }).options
  .server.handlers

const INCIDENT = 'status_incident_01h455vb4pex5vsknk084sn02q'

function post(body: Record<string, unknown>) {
  return POST({
    request: new Request(`http://test/api/v1/status/incidents/${INCIDENT}/updates`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
    params: { incidentId: INCIDENT },
  })
}

beforeEach(() => {
  mockWithApiKeyAuth.mockReset().mockResolvedValue({ principalId: 'principal_1' })
  mockPostIncidentUpdate.mockReset().mockResolvedValue({ id: INCIDENT })
})

describe('POST /api/v1/status/incidents/:incidentId/updates', () => {
  it('passes the caller\'s "notifySubscribers" choice to the domain', async () => {
    for (const notifySubscribers of [true, false]) {
      mockPostIncidentUpdate.mockClear()
      const res = await post({ status: 'identified', body: 'Found it.', notifySubscribers })
      expect(res.status).toBe(201)
      expect(mockPostIncidentUpdate).toHaveBeenCalledWith(
        INCIDENT,
        expect.objectContaining({ notifySubscribers }),
        { principalId: 'principal_1' }
      )
    }
  })

  it('leaves the default to the domain when the caller sends no choice', async () => {
    await post({ status: 'resolved', body: 'Fixed.' })
    const [, input] = mockPostIncidentUpdate.mock.calls[0]
    expect(input.notifySubscribers).toBeUndefined()
  })

  it('refuses a choice that is not a boolean', async () => {
    const res = await post({ status: 'resolved', body: 'Fixed.', notifySubscribers: 'yes' })
    expect(res.status).toBe(400)
    expect(mockPostIncidentUpdate).not.toHaveBeenCalled()
  })
})
