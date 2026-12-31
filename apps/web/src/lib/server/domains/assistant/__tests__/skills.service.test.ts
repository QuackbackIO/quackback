process.env.SECRET_KEY ||= 'test-secret-key-for-skills-abcdefghijklmnop'

import { describe, it, expect, beforeEach, afterEach, afterAll } from 'vitest'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import { canChangeAiItem } from '@/lib/shared/ai-permissions'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { agentSkills } from '@/lib/server/db'

import {
  compileSkillCatalogue,
  createSkill,
  deleteSkill,
  getSkillBody,
  listSkills,
  updateSkill,
} from '../skills.service'

const fixture = await createDbTestFixture({
  probe: async (db) => {
    await db.select({ id: agentSkills.id }).from(agentSkills).limit(0)
  },
})

describe.skipIf(!fixture.available)('skills.service (real DB, rolled back)', () => {
  beforeEach(fixture.begin)
  afterEach(fixture.rollback)
  afterAll(fixture.close)

  it('compiles assigned enabled skills under the catalogue budget', async () => {
    await createSkill(
      {
        name: 'Refund policy',
        whenToUse: 'Customer asks for a refund',
        instructions: 'Confirm the invoice, then propose issue_refund.',
        assignments: { agent: true, copilot: true },
        enabled: true,
      },
      testDb
    )
    await createSkill(
      {
        name: 'Copilot only',
        whenToUse: 'Internal billing question',
        instructions: 'Look up the subscription first.',
        assignments: { agent: false, copilot: true },
        enabled: true,
      },
      testDb
    )
    await createSkill(
      {
        name: 'Disabled',
        whenToUse: 'Never',
        instructions: 'Should not appear.',
        assignments: { agent: true, copilot: true },
        enabled: false,
      },
      testDb
    )

    const agentLines = await compileSkillCatalogue('agent', testDb)
    expect(agentLines.map((line) => line.name)).toEqual(['Refund policy'])
    const copilotLines = await compileSkillCatalogue('copilot', testDb)
    expect(copilotLines.map((line) => line.name)).toEqual(['Refund policy', 'Copilot only'])
  })

  it('returns a body only for the assigned agent and never leaks across agents', async () => {
    await createSkill(
      {
        name: 'Refund policy',
        whenToUse: 'Customer asks for a refund',
        instructions: 'Confirm then refund.',
        assignments: { agent: false, copilot: true },
        enabled: true,
      },
      testDb
    )
    expect(await getSkillBody('Refund policy', 'copilot', testDb)).toBe('Confirm then refund.')
    expect(await getSkillBody('Refund policy', 'agent', testDb)).toBeNull()
    expect(await getSkillBody('missing', 'copilot', testDb)).toBeNull()
  })

  it('requires permission for both assignments to move a skill and preserves the earlier version on refusal', async () => {
    const agent = { agent: true, copilot: false }
    const copilot = { agent: false, copilot: true }
    const row = await createSkill(
      {
        name: 'Order status',
        whenToUse: 'The customer asks when to expect delivery',
        instructions: 'Check the shipping date.',
        assignments: agent,
        enabled: true,
      },
      testDb
    )
    const change = { assignments: copilot, instructions: 'Check the dispatch record.' }
    for (const held of [PERMISSIONS.AI_TEAMMATE_MANAGE, PERMISSIONS.AI_CUSTOMER_MANAGE]) {
      await expect(
        updateSkill(
          row.id,
          change,
          (current, next) => {
            if (!canChangeAiItem(new Set([held]), current, next))
              throw new Error('Missing assignment permission')
          },
          testDb
        )
      ).rejects.toThrow('Missing assignment permission')
      expect(await getSkillBody(row.name, 'agent', testDb)).toBe(row.instructions)
      expect(await getSkillBody(row.name, 'copilot', testDb)).toBeNull()
    }
    await updateSkill(
      row.id,
      change,
      (current, next) => {
        expect(current).toEqual(agent)
        expect(next).toEqual(copilot)
        expect(
          canChangeAiItem(
            new Set([PERMISSIONS.AI_CUSTOMER_MANAGE, PERMISSIONS.AI_TEAMMATE_MANAGE]),
            current,
            next
          )
        ).toBe(true)
      },
      testDb
    )
    expect(await getSkillBody(row.name, 'agent', testDb)).toBeNull()
    expect(await getSkillBody(row.name, 'copilot', testDb)).toBe(change.instructions)
  })

  it('deletes a skill', async () => {
    const row = await createSkill(
      {
        name: 'Temp',
        whenToUse: 'Temp',
        instructions: 'Temp body',
        assignments: { agent: true, copilot: false },
        enabled: true,
      },
      testDb
    )
    await expect(
      deleteSkill(
        row.id,
        () => {
          throw new Error('blocked')
        },
        testDb
      )
    ).rejects.toThrow('blocked')
    expect(await listSkills(testDb)).toHaveLength(1)
    await deleteSkill(
      row.id,
      (current, next) => {
        expect(current).toEqual({ agent: true, copilot: false })
        expect(next).toBeNull()
      },
      testDb
    )
    expect(await listSkills(testDb)).toEqual([])
  })
})
