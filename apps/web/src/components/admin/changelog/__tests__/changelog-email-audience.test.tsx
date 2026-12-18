// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { expect, it, vi } from 'vitest'
import type { ChangelogId } from '@quackback/ids'
import { renderInEnglish } from '@/test/english-intl'
import { ChangelogEmailAudience } from '../changelog-email-audience'

vi.mock('@/lib/server/functions/changelog-translations', () => ({
  previewChangelogEmailAudienceFn: vi.fn(),
}))

it('separates audience rows in the text and names the fallback language', () => {
  const client = new QueryClient()
  const entryId = 'entry' as ChangelogId
  client.setQueryData(['changelog', 'emailAudience', entryId, []], {
    total: 2,
    ownLocale: 'en',
    languages: [
      { locale: 'de', count: 1, hasVersion: true },
      { locale: 'fr', count: 1, hasVersion: false },
    ],
  })
  const view = renderInEnglish(
    <QueryClientProvider client={client}>
      <ChangelogEmailAudience entryId={entryId} segmentIds={[]} />
    </QueryClientProvider>
  )
  expect(view.getByTestId('changelog-email-audience').textContent).toBe(
    'Email to 2 subscribers: Deutsch 1, Français 1 (no version yet, gets English)'
  )
})
