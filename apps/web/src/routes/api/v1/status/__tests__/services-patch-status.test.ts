/**
 * PATCH /api/v1/status/services/:serviceId with a `status`.
 *
 * A manual monitor's status is set as before. A checked monitor takes its
 * status from its check: the request is refused with 409 MONITOR_CONTROLLED
 * before anything is written, so a body that also renames the service
 * doesn't half apply.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ConflictError } from '@/lib/shared/errors'

const mockWithApiKeyAuth = vi.fn()
const mockAssertSettable = vi.fn()
const mockSetManualStatus = vi.fn()
const mockUpdateStatusComponent = vi.fn()
const mockFindFirst = vi.fn()

vi.mock('@/lib/server/domains/api/auth', () => ({
  withApiKeyAuth: (...args: unknown[]) => mockWithApiKeyAuth(...args),
  assertApiReadAccess: vi.fn(),
}))
vi.mock('@/lib/server/domains/status', () => ({
  assertStatusSettableByHand: (...args: unknown[]) => mockAssertSettable(...args),
  setManualStatus: (...args: unknown[]) => mockSetManualStatus(...args),
  updateStatusComponent: (...args: unknown[]) => mockUpdateStatusComponent(...args),
}))
vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: { query: { statusComponents: { findFirst: (...a: unknown[]) => mockFindFirst(...a) } } },
}))

import { patchStatusComponentHandler } from '../-service-handlers'

const SERVICE_ID = 'status_component_01h455vb4pex5vsknk084sn02q'
const CONTROLLED = new ConflictError(
  'MONITOR_CONTROLLED',
  "This monitor's status comes from its check, so it can't be set by hand."
)

function patch(body: Record<string, unknown>) {
  return patchStatusComponentHandler({
    request: new Request(`http://test/api/v1/status/services/${SERVICE_ID}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
    id: SERVICE_ID,
    noun: 'service',
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  mockWithApiKeyAuth.mockResolvedValue({ principalId: 'principal_1' })
  mockAssertSettable.mockResolvedValue(undefined)
  mockSetManualStatus.mockResolvedValue(undefined)
  mockUpdateStatusComponent.mockResolvedValue(undefined)
  mockFindFirst.mockResolvedValue({
    id: SERVICE_ID,
    groupId: null,
    name: 'Acme API',
    description: null,
    status: 'partial_outage',
    position: 0,
    showUptime: true,
    segmentIds: [],
  })
})

describe('PATCH a service status', () => {
  it("sets a manual monitor's status through the API", async () => {
    const res = await patch({ status: 'partial_outage' })
    expect(res.status).toBe(200)
    expect(mockSetManualStatus).toHaveBeenCalledWith(SERVICE_ID, 'partial_outage', 'api')
  })

  it('refuses a checked monitor with 409 MONITOR_CONTROLLED and writes nothing', async () => {
    mockAssertSettable.mockRejectedValue(CONTROLLED)
    const res = await patch({ status: 'major_outage', name: 'Acme Checkout' })
    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({
      error: { code: 'MONITOR_CONTROLLED', message: CONTROLLED.message },
    })
    expect(mockUpdateStatusComponent).not.toHaveBeenCalled()
    expect(mockSetManualStatus).not.toHaveBeenCalled()
  })

  it('still edits a checked monitor when no status is sent', async () => {
    const res = await patch({ name: 'Acme Checkout' })
    expect(res.status).toBe(200)
    expect(mockAssertSettable).not.toHaveBeenCalled()
    expect(mockUpdateStatusComponent).toHaveBeenCalled()
  })
})
