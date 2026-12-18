// @vitest-environment happy-dom
/**
 * The collection editor's language bar offers the languages the server lists
 * for the collection: the help center's languages less the one its own name
 * is in. A collection left in an old main language gets the main language,
 * and never its own. Each language shows whether it has a name yet.
 */
import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { renderInEnglish } from '@/test/english-intl'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, expect, it, vi } from 'vitest'
import type { ReactNode } from 'react'
import type { KbCategoryId } from '@quackback/ids'

vi.mock('@/lib/server/functions/admin', () => ({ listSegmentsFn: vi.fn(async () => []) }))
vi.mock('@/lib/client/queries/help-center', () => ({
  helpCenterQueries: {
    categories: () => ({ queryKey: ['hc', 'categories'], queryFn: async () => [] }),
  },
}))
vi.mock('@/lib/client/mutations/help-center', () => {
  const mutation = () => ({ isPending: false, mutateAsync: async () => ({}) })
  return { useCreateCategory: mutation, useUpdateCategory: mutation }
})
// The select's options open in a portal that happy-dom cannot lay out; a
// plain select stands in for it.
vi.mock('@/components/ui/select', () => ({
  Select: ({ value, children }: { value?: string; children: ReactNode }) => (
    <select value={value ?? ''} onChange={() => {}}>
      {children}
    </select>
  ),
  SelectTrigger: () => null,
  SelectValue: () => null,
  SelectContent: ({ children }: { children: ReactNode }) => <>{children}</>,
  SelectGroup: ({ children }: { children: ReactNode }) => <>{children}</>,
  SelectLabel: () => null,
  SelectSeparator: () => null,
  SelectItem: ({ value, children }: { value: string; children: ReactNode }) => (
    <option value={value}>{children}</option>
  ),
}))
const listTranslations = vi.hoisted(() =>
  vi.fn(async () => [{ locale: 'fr', name: 'Compte', description: 'Votre profil' }])
)
vi.mock('@/lib/server/functions/help-center-translations', () => ({
  getCategoryTranslationStatusesFn: vi.fn(async () => [
    { locale: 'de', status: 'untranslated', updatedAt: null },
    { locale: 'fr', status: 'translated', updatedAt: null },
  ]),
  listCategoryTranslationsFn: listTranslations,
  upsertCategoryTranslationFn: vi.fn(),
  deleteCategoryTranslationFn: vi.fn(),
}))

import { CategoryFormDialog } from '../category-form-dialog'
import { CategoryTranslationsSection } from '../category-translations-section'

afterEach(cleanup)

it('offers the main language and not its own to a collection left in an old main language', async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  // Main language German; the collection is still in English, now an extra language.
  client.setQueryData(['settings', 'helpCenterConfig'], {
    locales: { default: 'de', additional: ['en', 'fr'] },
  })
  renderInEnglish(
    <QueryClientProvider client={client}>
      <CategoryFormDialog
        open
        onOpenChange={() => {}}
        initialValues={{
          id: 'kb_category_1' as KbCategoryId,
          name: 'Account',
          description: null,
          icon: null,
          isPublic: true,
          segmentIds: [],
          parentId: null,
        }}
      />
    </QueryClientProvider>
  )

  const bar = await screen.findByRole('tablist', { name: 'Collection languages' })
  const tabs = [...bar.querySelectorAll('[role="tab"]')]
  expect(tabs.map((t) => t.textContent)).toEqual(['Deutsch', 'Français'])
  expect(tabs.map((t) => t.querySelector('[data-state]')?.getAttribute('data-state'))).toEqual([
    'missing',
    'published',
  ])
  await waitFor(() => expect(tabs[0]).toHaveAttribute('aria-selected', 'true'))

  fireEvent.click(tabs[1])
  await waitFor(() => expect(screen.getByLabelText('Name in Français')).toHaveValue('Compte'))
})

it('keeps a typed name and loads the untouched description before saving', async () => {
  let release!: () => void
  const pending = new Promise<void>((resolve) => {
    release = resolve
  })
  listTranslations.mockImplementationOnce(async () => {
    await pending
    return [{ locale: 'de', name: 'Konto', description: 'Dein Profil' }]
  })
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  renderInEnglish(
    <QueryClientProvider client={client}>
      <CategoryTranslationsSection categoryId={'kb_category_1' as KbCategoryId} />
    </QueryClientProvider>
  )

  const name = await screen.findByLabelText('Name in Deutsch')
  fireEvent.change(name, { target: { value: 'Neues Konto' } })
  const save = screen.getByRole('button', { name: 'Save Deutsch name' })
  const allowedEarly = !save.hasAttribute('disabled')
  release()

  await waitFor(() =>
    expect(screen.getByLabelText('Description in Deutsch')).toHaveValue('Dein Profil')
  )
  expect(name).toHaveValue('Neues Konto')
  expect(allowedEarly).toBe(false)
  expect(save).toBeEnabled()

  fireEvent.click(screen.getByRole('tab', { name: 'Français' }))
  expect(screen.getByLabelText('Name in Français')).not.toHaveValue('Neues Konto')
  await waitFor(() => expect(screen.getByLabelText('Name in Français')).toHaveValue('Compte'))
})
