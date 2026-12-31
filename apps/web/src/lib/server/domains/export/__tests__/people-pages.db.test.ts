import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createId } from '@quackback/ids'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import { principal, user } from '@/lib/server/db'
import { listPortalUsers } from '@/lib/server/domains/users/user.service'
import { createUsersExporter } from '../entities/users'

vi.mock('@/lib/server/db', async (original) => ({
  ...(await original<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))

const fixture = await createDbTestFixture()
const marker = createId('user')
async function seed(count: number, type: 'user' | 'anonymous', tied = false) {
  const ids = Array.from({ length: count }, () => createId('principal')).sort()
  const accounts = ids.map((id) => ({
    id: createId('user'),
    name: marker,
    email: id + '@example.test',
  }))
  await testDb.insert(user).values(accounts)
  await testDb.insert(principal).values(
    ids.map((id, index) => ({
      id,
      userId: accounts[index].id,
      role: 'user' as const,
      type,
      contactEmail: type === 'anonymous' ? accounts[index].email : null,
      createdAt: new Date(Date.UTC(2100, 0, 1, 0, 0, tied ? 0 : index)),
    }))
  )
  return ids.reverse()
}
describe('workspace people archive', () => {
  beforeEach(fixture.begin)
  afterEach(fixture.rollback)
  afterAll(fixture.close)

  it('continues after the lead that filled the last slot on the users page', async () => {
    const users = await seed(3, 'user')
    const leads = await seed(9, 'anonymous')
    const size = (await listPortalUsers({ lifecycle: 'users', limit: 1 }, [])).total + 1
    const exporter = createUsersExporter()
    const first = await exporter.fetchPage(0, size)
    expect(first.at(-1)?.principalId).toBe(leads[0])
    const next = await exporter.fetchPage(size, size)
    const last = await exporter.fetchPage(2 * size, size)
    const expected = users.concat(leads)
    const exported = first
      .concat(next, last)
      .map((r) => r.principalId)
      .filter((id) => expected.includes(id))
    expect(exported).toEqual(expected)
  })

  it.each(['users', 'leads'] as const)(
    'orders %s with the same creation time across pages',
    async (lifecycle) => {
      const expected = await seed(9, lifecycle === 'users' ? 'user' : 'anonymous', true)
      const ids = []
      for (const offset of [0, 3, 6]) {
        const page = await listPortalUsers({ lifecycle, search: marker, limit: 3, offset }, [])
        ids.push(...page.items.map((row) => row.principalId))
      }
      expect(ids).toEqual(expected)
    }
  )
})
