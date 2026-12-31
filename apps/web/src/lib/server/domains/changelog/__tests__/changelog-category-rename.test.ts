/**
 * CHG-A-49: renaming a label keeps its id, and a rename onto a taken name is
 * refused. Real DB, because the bug was a TypeID reaching a uuid column
 * through raw SQL, which only Postgres catches.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createId } from '@quackback/ids'

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))

import { createDbTestFixture } from '@/lib/server/__tests__/db-test-fixture'
import { changelogCategories } from '@/lib/server/db'
import {
  createChangelogCategory,
  listChangelogCategories,
  reorderChangelogCategories,
  updateChangelogCategory,
} from '../changelog-category.service'

const fixture = await createDbTestFixture({
  probe: async (db) => {
    await db.select({ id: changelogCategories.id }).from(changelogCategories).limit(0)
  },
})

const suffix = () => Math.random().toString(36).slice(2, 8)

describe.skipIf(!fixture.available)('changelog label writes (real DB)', () => {
  beforeEach(fixture.begin)
  afterEach(fixture.rollback)
  afterAll(fixture.close)

  it('rejects an unknown label without partially reordering the others', async () => {
    const first = await createChangelogCategory({ name: `First ${suffix()}`, color: '#123456' })
    const second = await createChangelogCategory({ name: `Second ${suffix()}`, color: '#123456' })
    const missing = createId('changelog_category')

    await expect(reorderChangelogCategories([second.id, missing, first.id])).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
    })
    const labels = await listChangelogCategories()
    expect(labels.find((row) => row.id === second.id)?.position).toBe(second.position)

    await reorderChangelogCategories([second.id, first.id])
    const reordered = await listChangelogCategories()
    expect(reordered.find((row) => row.id === second.id)?.position).toBe(0)
  })

  it('CHG-A-49 renaming a label keeps its id', async () => {
    const label = await createChangelogCategory({ name: `Fixes ${suffix()}`, color: '#123456' })

    const renamed = await updateChangelogCategory(label.id, { name: `Bug fixes ${suffix()}` })

    expect(renamed.id).toBe(label.id)
    expect(renamed.name).toMatch(/^Bug fixes /)
  })

  it('CHG-A-49 renaming a label to its own name in another case is allowed', async () => {
    const name = `Features ${suffix()}`
    const label = await createChangelogCategory({ name, color: '#123456' })

    const renamed = await updateChangelogCategory(label.id, { name: name.toUpperCase() })

    expect(renamed.name).toBe(name.toUpperCase())
  })

  it('CHG-A-49 a rename onto a taken name is refused', async () => {
    const taken = `Security ${suffix()}`
    await createChangelogCategory({ name: taken, color: '#123456' })
    const label = await createChangelogCategory({ name: `Other ${suffix()}`, color: '#123456' })

    await expect(
      updateChangelogCategory(label.id, { name: taken.toLowerCase() })
    ).rejects.toMatchObject({ code: 'DUPLICATE_NAME' })
  })
})
