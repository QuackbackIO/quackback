/**
 * A segment's slug is the stable key widget tokens and REST callers address it
 * by: it changes only when a new slug is set explicitly, never as a side
 * effect of renaming or editing the description. A segment that a board's
 * active access references cannot be deleted. Real database.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createId, type BoardId, type SegmentId } from '@quackback/ids'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import { and, auditLog, boards, eq, isNull, segments, DEFAULT_BOARD_ACCESS } from '@/lib/server/db'
import type { BoardAccess } from '@/lib/server/db'
import type { AuditActor } from '@/lib/server/audit/log'
import { isValidSegmentSlug } from '@/lib/shared/schemas/segments'

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))
vi.mock('@/lib/server/events/segment-scheduler', () => ({
  removeSegmentEvaluationSchedule: vi.fn(async () => undefined),
}))

import { createSegment, deleteSegment, updateSegment } from '../segment.service'

const fixture = await createDbTestFixture({
  probe: async (db) => {
    await db.select({ slug: segments.slug }).from(segments).limit(0)
    await db.select({ id: auditLog.id }).from(auditLog).limit(0)
  },
})

const suffix = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`

const actor: AuditActor = { userId: null, email: 'you@example.com', role: 'admin', type: 'user' }

async function seedSegment(slug: string, name = slug): Promise<SegmentId> {
  const id = createId('segment') as SegmentId
  await testDb.insert(segments).values({ id, name, slug, type: 'manual' })
  return id
}

async function seedBoard(name: string, access: Partial<BoardAccess>): Promise<BoardId> {
  const id = createId('board') as BoardId
  await testDb
    .insert(boards)
    .values({ id, name, slug: `b-${suffix()}`, access: { ...DEFAULT_BOARD_ACCESS, ...access } })
  return id
}

function segmentsAccess(ids: string[]): Partial<BoardAccess> {
  return {
    view: 'segments',
    vote: 'segments',
    comment: 'segments',
    submit: 'segments',
    segments: { view: ids, vote: ids, comment: ids, submit: ids },
  }
}

async function isLive(id: SegmentId): Promise<boolean> {
  const rows = await testDb
    .select({ id: segments.id })
    .from(segments)
    .where(and(eq(segments.id, id), isNull(segments.deletedAt)))
  return rows.length === 1
}

async function auditRows(event: string, id: string) {
  return testDb
    .select({ before: auditLog.beforeValue, after: auditLog.afterValue })
    .from(auditLog)
    .where(and(eq(auditLog.eventType, event), eq(auditLog.targetId, id)))
}

describe.skipIf(!fixture.available)('segment slugs (real DB)', () => {
  beforeEach(fixture.begin)
  afterEach(fixture.rollback)
  afterAll(fixture.close)

  describe('create', () => {
    it('derives the slug from the name and suffixes a taken one', async () => {
      const name = `Acme ${suffix()}`
      const first = await createSegment({ name, type: 'manual' })
      const second = await createSegment({ name, type: 'manual' })
      expect(second.slug).toBe(`${first.slug}-2`)
    })

    it('stores an explicit slug as given', async () => {
      const slug = `acme-${suffix()}`
      const seg = await createSegment({ name: 'Acme Corp', slug, type: 'manual' })
      expect(seg.slug).toBe(slug)
    })

    it('refuses an explicit slug another live segment holds', async () => {
      const slug = `acme-${suffix()}`
      await seedSegment(slug)
      await expect(createSegment({ name: 'Other', slug, type: 'manual' })).rejects.toMatchObject({
        code: 'DUPLICATE_SLUG',
        statusCode: 409,
      })
    })

    it.each(['Acme', 'acme corp', 'acme_corp', '', 'a'.repeat(101)])(
      'refuses the malformed slug %j',
      async (slug) => {
        await expect(createSegment({ name: 'Acme', slug, type: 'manual' })).rejects.toMatchObject({
          statusCode: 400,
        })
      }
    )

    it('caps a slug derived from a long name, and its suffix, at 100 characters', async () => {
      const name = `${'Acme '.repeat(30)}${suffix()}`
      const first = await createSegment({ name, type: 'manual' })
      expect(first.slug.length).toBeLessThanOrEqual(100)
      expect(isValidSegmentSlug(first.slug)).toBe(true)
      const second = await createSegment({ name, type: 'manual' })
      expect(second.slug).toMatch(/-2$/)
      expect(second.slug.length).toBeLessThanOrEqual(100)
      expect(isValidSegmentSlug(second.slug)).toBe(true)
    })

    it('suffixes a taken 100-character slug within 100 characters', async () => {
      const base = `${suffix()}${'a'.repeat(100)}`.slice(0, 100)
      await seedSegment(base)
      const seg = await createSegment({ name: base, type: 'manual' })
      expect(seg.slug).toBe(`${base.slice(0, 98)}-2`)
    })

    it('records segment.created', async () => {
      const seg = await createSegment({ name: `Acme ${suffix()}`, type: 'manual' }, actor)
      const rows = await auditRows('segment.created', seg.id)
      expect(rows).toHaveLength(1)
      expect(rows[0].after).toMatchObject({ name: seg.name, slug: seg.slug })
    })
  })

  describe('update', () => {
    it('keeps the slug when the segment is renamed', async () => {
      const slug = `acme-${suffix()}`
      const id = await seedSegment(slug, 'Acme')
      const seg = await updateSegment(id, { name: 'Acme Corporation' })
      expect(seg).toMatchObject({ name: 'Acme Corporation', slug })
    })

    it('keeps a slug that differs from the name when only the description changes', async () => {
      const slug = `legacy-${suffix()}`
      const id = await seedSegment(slug, 'Beta Testers!')
      const seg = await updateSegment(id, { name: 'Beta Testers!', description: 'Early access' })
      expect(seg.slug).toBe(slug)
    })

    it('changes the slug when a new one is given', async () => {
      const id = await seedSegment(`acme-${suffix()}`)
      const next = `globex-${suffix()}`
      const seg = await updateSegment(id, { slug: next })
      expect(seg.slug).toBe(next)
    })

    it('accepts its own stored slug unchanged, even one the format refuses', async () => {
      const legacy = `Legacy_${suffix()}`
      const id = await seedSegment(legacy)
      const seg = await updateSegment(id, { slug: legacy, description: 'kept' })
      expect(seg.slug).toBe(legacy)
    })

    it('refuses a slug another live segment holds', async () => {
      const taken = `globex-${suffix()}`
      await seedSegment(taken)
      const id = await seedSegment(`acme-${suffix()}`)
      await expect(updateSegment(id, { slug: taken })).rejects.toMatchObject({
        code: 'DUPLICATE_SLUG',
        statusCode: 409,
      })
    })

    it('refuses a malformed slug', async () => {
      const id = await seedSegment(`acme-${suffix()}`)
      await expect(updateSegment(id, { slug: 'Not A Slug' })).rejects.toMatchObject({
        statusCode: 400,
      })
    })

    it('records segment.updated with the values before and after', async () => {
      const slug = `acme-${suffix()}`
      const id = await seedSegment(slug, 'Acme')
      const next = `globex-${suffix()}`
      await updateSegment(id, { name: 'Globex', slug: next }, actor)
      const rows = await auditRows('segment.updated', id)
      expect(rows).toHaveLength(1)
      expect(rows[0].before).toMatchObject({ name: 'Acme', slug })
      expect(rows[0].after).toMatchObject({ name: 'Globex', slug: next })
    })

    it('records no segment.updated when name, slug and description are unchanged', async () => {
      const id = await seedSegment(`acme-${suffix()}`, 'Acme')
      await updateSegment(id, { name: 'Acme', description: null }, actor)
      await updateSegment(id, { color: '#000000' }, actor)
      expect(await auditRows('segment.updated', id)).toHaveLength(0)
    })
  })

  describe('delete', () => {
    it('refuses while a board grants access to the segment, naming the board', async () => {
      const id = await seedSegment(`acme-${suffix()}`)
      await seedBoard('Acme board', segmentsAccess([id]))
      const error = await deleteSegment(id).catch((e: unknown) => e)
      expect(error).toMatchObject({
        code: 'SEGMENT_IN_USE',
        statusCode: 409,
        values: { names: '"Acme board"' },
      })
      expect(await isLive(id)).toBe(true)
    })

    it('refuses when only one action is restricted to the segment', async () => {
      const id = await seedSegment(`acme-${suffix()}`)
      await seedBoard('Vote board', {
        view: 'anonymous',
        vote: 'segments',
        comment: 'authenticated',
        submit: 'authenticated',
        segments: { view: [], vote: [id], comment: [], submit: [] },
      })
      await expect(deleteSegment(id)).rejects.toMatchObject({ code: 'SEGMENT_IN_USE' })
    })

    it('reads a stored matrix missing actions the way the access check does', async () => {
      const id = await seedSegment(`acme-${suffix()}`)
      // No submit tier stored: it inherits view's `segments`, so the submit
      // list grants access.
      await testDb.insert(boards).values({
        id: createId('board') as BoardId,
        name: 'Older board',
        slug: `b-${suffix()}`,
        access: { view: 'segments', segments: { submit: [id] } } as unknown as BoardAccess,
      })
      await expect(deleteSegment(id)).rejects.toMatchObject({ code: 'SEGMENT_IN_USE' })
    })

    it.each(['vote', 'comment'] as const)(
      'reads a missing %s tier as submit, not view',
      async (action) => {
        const id = await seedSegment(`acme-${suffix()}`)
        // view lets everyone in and submit is restricted with no list of its
        // own: only the action falling back to submit makes its list count.
        await testDb.insert(boards).values({
          id: createId('board') as BoardId,
          name: 'Older board',
          slug: `b-${suffix()}`,
          access: {
            view: 'anonymous',
            submit: 'segments',
            segments: { [action]: [id] },
          } as unknown as BoardAccess,
        })
        await expect(deleteSegment(id)).rejects.toMatchObject({ code: 'SEGMENT_IN_USE' })
      }
    )

    it('allows a segment only an inactive list mentions', async () => {
      const id = await seedSegment(`acme-${suffix()}`)
      await seedBoard('Open board', {
        view: 'anonymous',
        vote: 'authenticated',
        comment: 'authenticated',
        submit: 'authenticated',
        segments: { view: [id], vote: [id], comment: [id], submit: [id] },
      })
      await deleteSegment(id)
      expect(await isLive(id)).toBe(false)
    })

    it('allows a segment only a deleted board references', async () => {
      const id = await seedSegment(`acme-${suffix()}`)
      const boardId = await seedBoard('Gone board', segmentsAccess([id]))
      await testDb.update(boards).set({ deletedAt: new Date() }).where(eq(boards.id, boardId))
      await deleteSegment(id)
      expect(await isLive(id)).toBe(false)
    })

    it('records segment.deleted', async () => {
      const slug = `acme-${suffix()}`
      const id = await seedSegment(slug, 'Acme')
      await deleteSegment(id, actor)
      const rows = await auditRows('segment.deleted', id)
      expect(rows).toHaveLength(1)
      expect(rows[0].before).toMatchObject({ name: 'Acme', slug })
    })
  })
})
