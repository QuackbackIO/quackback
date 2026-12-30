import { expect } from '../../support/fixtures'
import { test } from '../../product/rest-journeys'

test.use({ ownAccount: true })
for (const [title, path, field, value] of [
  ['API-R-208 an agent can mark themselves away', 'inbox/availability', 'availability', 'away'],
  ['API-R-209 a teammate can update their profile', 'profile', 'name', 'Avery Finch'],
  [
    'API-R-210 a teammate can mute email notifications',
    'notifications/preferences',
    'emailMuted',
    true,
  ],
] as const) {
  test(title, { tag: '@core' }, async ({ rest: { writer, reader } }) => {
    const before = await reader.get(path)
    expect(before[field]).not.toEqual(value)
    const change = { [field]: value }
    await reader.refused('PATCH', path, change, 'write:account')
    expect(await reader.get(path)).toEqual(before)
    try {
      await writer.request('PATCH', path, change)
      expect(await reader.get(path)).toMatchObject(change)
    } finally {
      await writer.request('PATCH', path, { [field]: before[field] })
    }
  })
}
