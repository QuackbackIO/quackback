import { beforeEach, describe, expect, it, vi } from 'vitest'

const calls: string[] = []
vi.mock('@/lib/server/domains/status/prober', () => ({
  stopProber: vi.fn(async () => void calls.push('prober-stop')),
  startProber: vi.fn(() => void calls.push('prober-start')),
}))
vi.mock('@/lib/server/domains/status/status.ingest-liveness', () => ({
  stopIngestLivenessStamps: vi.fn(() => void calls.push('ingest-stop')),
  startIngestLivenessStamps: vi.fn(() => void calls.push('ingest-start')),
}))

import { runE2eProberControl } from '../prober-control'

beforeEach(() => {
  calls.length = 0
})

describe('runE2eProberControl', () => {
  it('runs each named action', async () => {
    for (const action of ['prober-stop', 'prober-start', 'ingest-stop', 'ingest-start']) {
      expect(await runE2eProberControl({ action })).toEqual({ ok: true, action })
    }
    expect(calls).toEqual(['prober-stop', 'prober-start', 'ingest-stop', 'ingest-start'])
  })

  it('refuses anything else and runs nothing', async () => {
    for (const body of [{}, null, { action: 'toString' }, { action: 'prober-restart' }]) {
      expect(await runE2eProberControl(body)).toMatchObject({ ok: false })
    }
    expect(calls).toEqual([])
  })
})
