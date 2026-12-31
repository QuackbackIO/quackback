import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import { assistantGuidanceRules, eq } from '@/lib/server/db'
import {
  applyGuidanceBudget,
  assistantGuidanceRuleInputSchema,
} from '@/lib/shared/assistant/guidance'

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))

import {
  createGuidanceRule,
  deleteGuidanceRule,
  listEnabledGuidanceCandidates,
  listGuidanceRules,
  reorderGuidanceRules,
  updateGuidanceRule,
} from '../guidance.service'

const AGENT = { agent: true, copilot: false }
const COPILOT = { agent: false, copilot: true }
const BOTH = { agent: true, copilot: true }
const NEITHER = { agent: false, copilot: false }

const fixture = await createDbTestFixture({
  probe: async (db) => {
    await db.select({ name: assistantGuidanceRules.name }).from(assistantGuidanceRules).limit(0)
  },
})

describe('guidance shared contract', () => {
  it('normalizes text, preserves Unicode/newlines, and represents always-on as null', () => {
    const parsed = assistantGuidanceRuleInputSchema.parse({
      name: '  Ref\u0000unds  ',
      appliesWhen: ' \u0007 ',
      instruction: '  مرحبا\nExplain it.\u007f  ',
    })

    expect(parsed).toMatchObject({
      name: 'Refunds',
      appliesWhen: null,
      instruction: 'مرحبا\nExplain it.',
      enabled: true,
      priority: 0,
    })
  })

  it('refuses a rule on neither assistant', () => {
    expect(() =>
      assistantGuidanceRuleInputSchema.parse({
        name: 'Nowhere',
        instruction: 'Do something.',
        availability: { agent: false, copilot: false },
      })
    ).toThrow(/at least one/)
  })

  it('skips an oversized instruction and continues within the character budget', () => {
    const rules = [
      { id: 'oversized', instruction: 'x'.repeat(4_001) },
      { id: 'first', instruction: 'a'.repeat(3_000) },
      { id: 'does-not-fit', instruction: 'b'.repeat(1_001) },
      { id: 'later-shorter', instruction: 'c'.repeat(1_000) },
    ]

    expect(applyGuidanceBudget(rules).map((rule) => rule.id)).toEqual(['first', 'later-shorter'])
  })
})

describe.skipIf(!fixture.available)('guidance.service (real DB, rolled back)', () => {
  beforeEach(fixture.begin)
  afterEach(fixture.rollback)
  afterAll(fixture.close)

  it('creates normalized V3 guidance with defaults and lists by priority', async () => {
    const lower = await createGuidanceRule({
      name: '  Refund policy\u0000 ',
      appliesWhen: '   ',
      instruction: '  Always mention it.\u0007 ',
      availability: AGENT,
      priority: 2,
    })
    const higher = await createGuidanceRule({
      name: 'Security',
      appliesWhen: 'When a security issue is reported',
      instruction: 'Hand off to the security team.',
      availability: AGENT,
      priority: 1,
    })

    expect(lower).toMatchObject({
      name: 'Refund policy',
      appliesWhen: null,
      instruction: 'Always mention it.',
      agent: 'agent',
      availability: AGENT,
      availableToAgent: true,
      availableToCopilot: false,
      enabled: true,
      priority: 2,
    })
    expect((await listGuidanceRules()).map((rule) => rule.id)).toEqual([higher.id, lower.id])
  })

  it('prefilters enabled candidates by resolved agent', async () => {
    const everywhere = await createGuidanceRule({
      name: 'Everywhere',
      instruction: 'Always applies.',
      availability: AGENT,
      priority: 1,
    })
    const alsoScoped = await createGuidanceRule({
      name: 'Also scoped',
      instruction: 'Also applies.',
      availability: AGENT,
      priority: 2,
    })
    await createGuidanceRule({
      name: 'Copilot rule',
      instruction: 'Copilot only.',
      availability: COPILOT,
    })
    await createGuidanceRule({
      name: 'Disabled',
      instruction: 'Disabled.',
      availability: AGENT,
      enabled: false,
    })

    const candidates = await listEnabledGuidanceCandidates({ agent: 'agent' })
    expect(candidates.map((rule) => rule.id)).toEqual([everywhere.id, alsoScoped.id])
  })

  it('orders candidate ties by createdAt and caps the list at 25', async () => {
    await testDb.insert(assistantGuidanceRules).values(
      Array.from({ length: 27 }, (_, index) => ({
        name: `Rule ${index}`,
        instruction: `Instruction ${index}`,
        agent: 'agent',
        priority: 0,
        createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, index)),
      }))
    )

    const candidates = await listEnabledGuidanceCandidates({ agent: 'agent' })
    expect(candidates).toHaveLength(25)
    expect(candidates.map((rule) => rule.name)).toEqual(
      Array.from({ length: 25 }, (_, index) => `Rule ${index}`)
    )
  })

  it('updates every V3 field and normalizes an empty condition to always-on', async () => {
    const rule = await createGuidanceRule({
      name: 'Original',
      instruction: 'Original instruction',
      availability: AGENT,
    })
    const updated = await updateGuidanceRule(rule.id, {
      name: ' Updated ',
      appliesWhen: '\u0000 ',
      instruction: ' Updated instruction ',
      availability: COPILOT,
      enabled: false,
      priority: 7,
    })

    expect(updated).toMatchObject({
      name: 'Updated',
      appliesWhen: null,
      instruction: 'Updated instruction',
      agent: 'copilot',
      availability: COPILOT,
      enabled: false,
      priority: 7,
    })
  })

  it('keeps priorities intact when a reorder contains a duplicate, deleted or unmanaged rule', async () => {
    const first = await createGuidanceRule({
      name: 'First',
      instruction: 'First body',
      availability: AGENT,
    })
    const second = await createGuidanceRule({
      name: 'Second',
      instruction: 'Second body',
      availability: COPILOT,
    })
    const removed = await createGuidanceRule({
      name: 'Old',
      instruction: 'Old body',
      availability: AGENT,
    })
    await deleteGuidanceRule(removed.id)
    const order = async () =>
      (await listGuidanceRules()).map(({ id, priority }) => ({ id, priority }))
    const before = await order()
    for (const extra of [second.id, removed.id]) {
      await expect(reorderGuidanceRules([second.id, first.id, extra])).rejects.toMatchObject({
        code: 'VALIDATION_ERROR',
      })
      expect(await order()).toEqual(before)
    }
    await expect(
      reorderGuidanceRules([second.id, first.id], (sides) => {
        if (sides.agent) throw new Error('Agent permission required')
      })
    ).rejects.toThrow('Agent permission required')
    expect(await order()).toEqual(before)
  })

  it('reorders priorities and deletes rules', async () => {
    const a = await createGuidanceRule({ name: 'A', instruction: 'A body', availability: AGENT })
    const b = await createGuidanceRule({ name: 'B', instruction: 'B body', availability: AGENT })
    const c = await createGuidanceRule({ name: 'C', instruction: 'C body', availability: AGENT })

    await reorderGuidanceRules([c.id, a.id, b.id])
    expect((await listGuidanceRules()).map((rule) => rule.id)).toEqual([c.id, a.id, b.id])

    await deleteGuidanceRule(a.id)
    expect((await listGuidanceRules()).map((rule) => rule.id)).not.toContain(a.id)
  })

  it('rejects invalid and over-limit V3 fields at the service layer', async () => {
    await expect(
      createGuidanceRule({ name: 'x'.repeat(81), instruction: 'Fine.', availability: AGENT })
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
    await expect(
      createGuidanceRule({
        name: 'Fine',
        appliesWhen: 'x'.repeat(501),
        instruction: 'Fine.',
        availability: AGENT,
      })
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
    await expect(
      createGuidanceRule({ name: 'Fine', instruction: 'x'.repeat(1_001), availability: AGENT })
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
    await expect(
      createGuidanceRule({
        name: 'Fine',
        instruction: 'Fine.',
        availability: { agent: false, copilot: false },
      })
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
    await expect(createGuidanceRule({ name: 'Fine', instruction: 'Fine.' })).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
    })
  })

  describe('shared guidance: which rules each agent kind gets', () => {
    /** Seed one enabled rule per shape, legacy rows written as an older build did. */
    async function seedEveryShape() {
      const rows = await testDb
        .insert(assistantGuidanceRules)
        .values([
          { name: 'legacy agent', instruction: 'x', agent: 'agent' },
          { name: 'legacy copilot', instruction: 'x', agent: 'copilot' },
          { name: 'legacy workspace', instruction: 'x', agent: 'workspace' },
          // A legacy workspace rule after the startup backfill set its flags.
          {
            name: 'backfilled workspace',
            instruction: 'x',
            agent: 'workspace',
            availableToAgent: false,
            availableToCopilot: false,
          },
        ])
        .returning()
      await createGuidanceRule({ name: 'both', instruction: 'x', availability: BOTH })
      await createGuidanceRule({ name: 'agent only', instruction: 'x', availability: AGENT })
      await createGuidanceRule({ name: 'copilot only', instruction: 'x', availability: COPILOT })
      return rows
    }

    const namesFor = async (agent: 'agent' | 'copilot' | 'workspace') =>
      (await listEnabledGuidanceCandidates({ agent })).map((rule) => rule.name).sort()

    it('the Agent gets rules on the Agent, legacy Agent rules included', async () => {
      await seedEveryShape()
      expect(await namesFor('agent')).toEqual(['agent only', 'both', 'legacy agent'])
    })

    it('Copilot gets rules on Copilot, legacy Copilot rules included', async () => {
      await seedEveryShape()
      expect(await namesFor('copilot')).toEqual(['both', 'copilot only', 'legacy copilot'])
    })

    it('the Home chat keeps exactly its legacy workspace rules, never Copilot ones', async () => {
      await seedEveryShape()
      expect(await namesFor('workspace')).toEqual(['backfilled workspace', 'legacy workspace'])
    })

    it('a legacy row reads its availability from its owner', async () => {
      await seedEveryShape()
      const byName = new Map((await listGuidanceRules()).map((rule) => [rule.name, rule]))
      expect(byName.get('legacy agent')?.availability).toEqual(AGENT)
      expect(byName.get('legacy copilot')?.availability).toEqual(COPILOT)
      expect(byName.get('legacy workspace')?.availability).toEqual(NEITHER)
    })

    it('a write keeps the legacy owner a never-wider mirror, never workspace', async () => {
      const both = await createGuidanceRule({ name: 'b', instruction: 'x', availability: BOTH })
      const copilot = await createGuidanceRule({
        name: 'c',
        instruction: 'x',
        availability: COPILOT,
      })
      expect(both.agent).toBe('agent')
      expect(copilot.agent).toBe('copilot')
    })

    it('authorize sees the current availability under the lock and can refuse the write', async () => {
      const rule = await createGuidanceRule({ name: 'r', instruction: 'x', availability: BOTH })
      const seen: unknown[] = []
      await expect(
        updateGuidanceRule(rule.id, { name: 'changed' }, (current) => {
          seen.push(current)
          throw new Error('refused')
        })
      ).rejects.toThrow('refused')
      expect(seen).toEqual([BOTH])
      expect((await listGuidanceRules()).find((r) => r.id === rule.id)?.name).toBe('r')

      await expect(
        deleteGuidanceRule(rule.id, () => {
          throw new Error('refused')
        })
      ).rejects.toThrow('refused')
      expect((await listGuidanceRules()).map((r) => r.id)).toContain(rule.id)
    })

    it('a legacy-only edit from an older replica wins over flags the backfill set', async () => {
      // Backfilled: on the Agent only. An older replica then moves it to Copilot.
      const [row] = await testDb
        .insert(assistantGuidanceRules)
        .values({
          name: 'moved',
          instruction: 'x',
          agent: 'agent',
          availableToAgent: true,
          availableToCopilot: false,
        })
        .returning()
      await testDb
        .update(assistantGuidanceRules)
        .set({ agent: 'copilot' })
        .where(eq(assistantGuidanceRules.id, row.id))
      expect(await namesFor('agent')).not.toContain('moved')
      expect(await namesFor('copilot')).toContain('moved')
      // A write from this build keeps the flags it sets.
      await updateGuidanceRule(row.id, { availability: BOTH })
      expect(await namesFor('agent')).toContain('moved')
      expect(await namesFor('copilot')).toContain('moved')
    })

    it('a Home chat rule keeps its owner: its assistants cannot be changed, other edits can', async () => {
      const [row] = await testDb
        .insert(assistantGuidanceRules)
        .values({ name: 'home only', instruction: 'x', agent: 'workspace' })
        .returning()
      await expect(updateGuidanceRule(row.id, { availability: COPILOT })).rejects.toMatchObject({
        code: 'VALIDATION_ERROR',
      })
      expect(await namesFor('workspace')).toContain('home only')
      await updateGuidanceRule(row.id, { enabled: false })
      expect(await namesFor('workspace')).not.toContain('home only')
    })

    it('a legacy workspace rule asks for the Copilot side when changed', async () => {
      const [row] = await testDb
        .insert(assistantGuidanceRules)
        .values({ name: 'home', instruction: 'x', agent: 'workspace' })
        .returning()
      const seen: unknown[] = []
      await deleteGuidanceRule(row.id, (current) => {
        seen.push(current)
      })
      expect(seen).toEqual([COPILOT])
    })
  })
})
