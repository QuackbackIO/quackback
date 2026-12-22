/**
 * The spam filter settings hold two independent controls: the trusted-sender
 * list and the AI classifier switch. Saving one must keep the other, or
 * editing the list would silently turn the classifier back on.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

const hoisted = vi.hoisted(() => ({
  stored: null as string | null,
  written: [] as string[],
}))

vi.mock('../settings.helpers', () => ({
  writeLockedSettings: async (_: unknown, write: (tx: unknown, row: unknown) => unknown) => {
    const { db } = await import('@/lib/server/db')
    return write(db, { id: 'settings_1', spamFilterConfig: hoisted.stored })
  },
}))
vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: {
    update: () => ({
      set: (patch: { spamFilterConfig: string }) => ({
        where: async () => {
          hoisted.written.push(patch.spamFilterConfig)
          hoisted.stored = patch.spamFilterConfig
        },
      }),
    }),
  },
}))

import { updateSpamFilterConfig, spamFilterRevision } from '../settings.spam'

beforeEach(() => {
  hoisted.stored = null
  hoisted.written = []
})

describe('updateSpamFilterConfig', () => {
  it('checks a reviewed replacement against the latest stored version before writing', async () => {
    const revision = spamFilterRevision({ trustedSenders: [], aiClassifier: true })
    await updateSpamFilterConfig({ trustedSenders: ['Example.test'], revision })
    await expect(updateSpamFilterConfig({ revision, aiClassifier: false })).rejects.toMatchObject({
      code: 'STALE_REVIEW',
    })
    expect(hoisted.written).toHaveLength(1)
    expect(JSON.parse(hoisted.written[0])).toEqual({
      trustedSenders: ['example.test'],
      aiClassifier: true,
    })
  })
  it('keeps the AI classifier off when only the trusted-sender list is saved', async () => {
    hoisted.stored = JSON.stringify({ trustedSenders: [], aiClassifier: false })
    const result = await updateSpamFilterConfig({ trustedSenders: ['acme.com'] })
    expect(result).toEqual({ trustedSenders: ['acme.com'], aiClassifier: false })
    expect(JSON.parse(hoisted.written[0])).toEqual(result)
  })

  it('keeps the trusted-sender list when only the switch is saved', async () => {
    hoisted.stored = JSON.stringify({ trustedSenders: ['jane@acme.com'], aiClassifier: false })
    const result = await updateSpamFilterConfig({ aiClassifier: true })
    expect(result).toEqual({ trustedSenders: ['jane@acme.com'], aiClassifier: true })
  })
})
