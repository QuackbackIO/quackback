import { beforeEach, describe, expect, it, vi } from 'vitest'

const mockFindFirst = vi.fn()
const mockDeleteReturning = vi.fn()
const mockNotifyUserSyncIntegrations = vi.fn()
const mockInsertReturning = vi.fn()
const mockUpdateReturning = vi.fn()

vi.mock('@/lib/server/db', async (importOriginal) => ({
  // Spread the real db module so tables/operators stay current; override only what this suite drives.
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: {
    transaction: vi.fn(async (fn) =>
      fn({
        execute: vi.fn(async () => []),
        query: { segments: { findFirst: (...args: unknown[]) => mockFindFirst(...args) } },
        select: vi.fn(() => ({
          from: vi.fn(() => ({ where: (...args: unknown[]) => mockDeleteReturning(...args) })),
        })),
        delete: vi.fn(() => ({ where: vi.fn(async () => undefined) })),
      })
    ),
    query: {
      segments: {
        findFirst: (...args: unknown[]) => mockFindFirst(...args),
      },
    },
    delete: vi.fn(() => ({
      where: vi.fn(() => ({
        returning: (...args: unknown[]) => mockDeleteReturning(...args),
      })),
    })),
    insert: vi.fn(() => ({
      values: vi.fn(() => ({
        returning: (...args: unknown[]) => mockInsertReturning(...args),
      })),
    })),
    update: vi.fn(() => ({
      set: vi.fn(() => ({
        where: vi.fn(() => ({
          returning: (...args: unknown[]) => mockUpdateReturning(...args),
        })),
      })),
    })),
  },
  eq: vi.fn(),
  and: vi.fn(),
  inArray: vi.fn(),
  isNull: vi.fn(),
  asc: vi.fn(),
  sql: Object.assign(vi.fn(), {
    raw: vi.fn(),
    join: vi.fn(),
  }),
}))

vi.mock('@/lib/server/integrations/user-sync-notify', () => ({
  notifyUserSyncIntegrations: (...args: unknown[]) => mockNotifyUserSyncIntegrations(...args),
}))

describe('evaluateDynamicSegment', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('notifies removed users when a dynamic segment has no rules', async () => {
    mockFindFirst.mockResolvedValue({
      id: 'segment_test123',
      name: 'Enterprise',
      description: null,
      type: 'dynamic',
      color: '#6b7280',
      rules: null,
      evaluationSchedule: null,
      weightConfig: null,
      createdAt: new Date('2024-01-01T00:00:00Z'),
      updatedAt: new Date('2024-01-01T00:00:00Z'),
    })
    mockDeleteReturning.mockResolvedValue([
      { principalId: 'principal_a', addedBy: 'dynamic' },
      { principalId: 'principal_b', addedBy: 'dynamic' },
    ])
    mockNotifyUserSyncIntegrations.mockResolvedValue(undefined)

    const { evaluateDynamicSegment } = await import('../segment.evaluation')

    const result = await evaluateDynamicSegment('segment_test123' as never)

    expect(result).toEqual({
      segmentId: 'segment_test123',
      added: 0,
      removed: 2,
    })
    await vi.waitFor(() => {
      expect(mockNotifyUserSyncIntegrations).toHaveBeenCalledTimes(1)
    })
    expect(mockNotifyUserSyncIntegrations).toHaveBeenCalledWith(
      'Enterprise',
      [],
      ['principal_a', 'principal_b'],
      expect.objectContaining({ segmentId: 'segment_test123', executor: expect.any(Object) })
    )
  })
})

describe('createSegment', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('reports a slug taken between the check and the insert as a duplicate', async () => {
    mockFindFirst.mockResolvedValue(undefined)
    mockInsertReturning.mockRejectedValue(
      Object.assign(new Error('duplicate key'), { code: '23505' })
    )
    const { createSegment } = await import('../segment.service')

    await expect(
      createSegment({ name: 'Acme', slug: 'acme', type: 'manual' })
    ).rejects.toMatchObject({ code: 'DUPLICATE_SLUG', statusCode: 409 })
  })
})

describe('updateSegment', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('reports a slug taken between the check and the update as a duplicate', async () => {
    mockFindFirst
      .mockResolvedValueOnce({
        id: 'segment_acme',
        name: 'Acme',
        slug: 'acme',
        description: null,
        type: 'manual',
        color: '#6b7280',
        rules: null,
        evaluationSchedule: null,
        weightConfig: null,
        createdAt: new Date('2024-01-01T00:00:00Z'),
        updatedAt: new Date('2024-01-01T00:00:00Z'),
      })
      .mockResolvedValue(undefined)
    mockUpdateReturning.mockRejectedValue(
      Object.assign(new Error('duplicate key'), { code: '23505' })
    )
    const { updateSegment } = await import('../segment.service')

    await expect(updateSegment('segment_acme' as never, { slug: 'globex' })).rejects.toMatchObject({
      code: 'DUPLICATE_SLUG',
      statusCode: 409,
    })
  })
})
