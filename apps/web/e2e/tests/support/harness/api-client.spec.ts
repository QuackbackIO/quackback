import { test, expect } from '../../../support/fixtures'
import { apiFor, createKey, disposeKeys, uuidOf } from '../../../support/api-client'
import { supportDb } from '../../../support/db'

test(
  'disposeKeys revokes later keys and reports the first failure',
  { tag: '@core' },
  async ({ playwright, baseURL, people }) => {
    const anonymous = await apiFor(playwright, baseURL, null)
    const closed = await apiFor(playwright, baseURL, null)
    await closed.dispose()
    const { key, id } = createKey({
      creatorEmail: people.people.admin.email,
      scopes: ['read:chat'],
    })
    const valid = await apiFor(playwright, baseURL, key)
    await expect(disposeKeys(anonymous, closed, valid)).rejects.toThrow(
      'Invalid or missing API key'
    )
    const [row] = await supportDb()`SELECT revoked_at FROM api_keys WHERE id = ${uuidOf(id)}`
    expect(row.revoked_at).not.toBeNull()
  }
)
