// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ReactNode } from 'react'
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { renderInEnglish } from '@/test/english-intl'

vi.mock('@tanstack/react-router', () => ({
  Link: ({ to, children }: { to: string; children: ReactNode }) => <a href={to}>{children}</a>,
}))
const toastError = vi.hoisted(() => vi.fn())
vi.mock('sonner', () => ({ toast: { error: toastError } }))

const { LanguageTexts } = await import('../language-texts')

const onSave = vi.fn()
const onDraft = vi.fn()

const FIELDS = [
  { key: 'title', id: 'title', label: 'Title', maxLength: 200 },
  { key: 'search', id: 'search', label: 'Search', maxLength: 200, extraOnly: true },
]

function show(props: Partial<Parameters<typeof LanguageTexts>[0]> = {}) {
  return renderInEnglish(
    <LanguageTexts
      languages={{
        defaultLanguage: 'en',
        extra: ['de', 'ar'],
        held: [],
        canTranslate: true,
      }}
      fields={FIELDS}
      saved={(language) => ({ en: { title: 'Hello' }, ar: { title: 'مرحبا' } })[language] ?? {}}
      onSave={onSave}
      onDraft={onDraft}
      canAddLanguage
      {...props}
    />
  )
}

const tab = (name: string) => screen.getByRole('tab', { name: new RegExp(name) })
const title = () => screen.getByLabelText<HTMLInputElement>('Title')

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  vi.resetAllMocks()
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('settings texts by language', () => {
  it('moves between the tabs with the arrow keys, and names the panel by its language', async () => {
    show()
    expect(screen.getByRole('tabpanel', { name: /English/ })).toContainElement(title())
    const list = screen.getByRole('tablist')
    act(() => tab('English').focus())
    fireEvent.keyDown(list.ownerDocument.activeElement!, { key: 'ArrowRight' })
    await waitFor(() => expect(tab('Deutsch')).toHaveFocus())
    expect(tab('English')).toHaveAttribute('tabindex', '-1')
    fireEvent.click(tab('العربية'))
    expect(screen.getByRole('tabpanel', { name: 'العربية' })).toContainElement(title())
  })

  it('opens on the default language, with a tab for each language', () => {
    show()
    expect(screen.getAllByRole('tab').map((t) => t.textContent)).toEqual([
      'EnglishDefault',
      'Deutsch',
      'العربية',
    ])
    expect(title().value).toBe('Hello')
    expect(screen.queryByLabelText('Search')).toBeNull()
    expect(screen.queryByRole('link')).toBeNull()
  })

  it('links to the Languages page when there are no others, for someone it opens for', () => {
    const languages = { defaultLanguage: 'en', extra: [], held: [], canTranslate: true }
    show({ languages })
    expect(screen.getByRole('link', { name: 'Add a language' }).getAttribute('href')).toBe(
      '/admin/settings/languages'
    )
    cleanup()
    show({ languages, canAddLanguage: false })
    expect(screen.queryByRole('link')).toBeNull()
  })

  it('writes a right-to-left language from the right', () => {
    show()
    expect(title().dir).toBe('ltr')
    fireEvent.click(tab('العربية'))
    expect(title().dir).toBe('rtl')
    expect(title().lang).toBe('ar')
    expect(screen.getByLabelText('Search')).toBeTruthy()
  })

  it('saves what is typed after a pause', () => {
    show()
    fireEvent.change(title(), { target: { value: 'Hi' } })
    expect(onSave).not.toHaveBeenCalled()
    act(() => void vi.advanceTimersByTime(800))
    expect(onSave).toHaveBeenCalledExactlyOnceWith('en', { title: 'Hi' })
  })

  it('saves an edit to its own language when the tab changes first', () => {
    show()
    fireEvent.click(tab('العربية'))
    fireEvent.change(title(), { target: { value: 'أهلا' } })
    fireEvent.click(tab('English'))
    expect(onSave).toHaveBeenCalledExactlyOnceWith('ar', { title: 'أهلا', search: '' })
    act(() => void vi.advanceTimersByTime(2000))
    expect(onSave).toHaveBeenCalledTimes(1)
    fireEvent.click(tab('العربية'))
    expect(title().value).toBe('أهلا')
  })

  it('says a language has no version, and lets one be written by hand', () => {
    show({
      languages: { defaultLanguage: 'en', extra: ['de'], held: [], canTranslate: false },
    })
    fireEvent.click(tab('Deutsch'))
    expect(screen.getByText('No German version yet. Readers see English.')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Translate with AI' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Write it' }))
    fireEvent.change(title(), { target: { value: 'Hallo' } })
    fireEvent.blur(title())
    expect(onSave).toHaveBeenCalledExactlyOnceWith('de', { title: 'Hallo', search: '' })
  })

  it('keeps the fields when all their text is cleared', () => {
    show()
    fireEvent.click(tab('العربية'))
    fireEvent.change(title(), { target: { value: '' } })
    fireEvent.blur(title())
    expect(onSave).toHaveBeenCalledExactlyOnceWith('ar', { title: '', search: '' })
    expect(title().value).toBe('')
  })

  describe('an AI draft', () => {
    async function draft() {
      onDraft.mockResolvedValue({ kind: 'draft', texts: { title: 'Hallo' } })
      show()
      fireEvent.click(tab('Deutsch'))
      fireEvent.click(screen.getByRole('button', { name: 'Translate with AI' }))
      await waitFor(() => expect(title().value).toBe('Hallo'))
    }

    it('fills the fields and waits to be saved', async () => {
      await draft()
      expect(onDraft).toHaveBeenCalledExactlyOnceWith('de', { title: 'Hello' })
      // An edit to the draft is part of it.
      fireEvent.change(title(), { target: { value: 'Hallo!' } })
      fireEvent.blur(title())
      act(() => void vi.advanceTimersByTime(2000))
      fireEvent.click(tab('English'))
      fireEvent.click(tab('Deutsch'))
      expect(onSave).not.toHaveBeenCalled()

      fireEvent.click(screen.getByRole('button', { name: 'Save' }))
      expect(onSave).toHaveBeenCalledExactlyOnceWith('de', { title: 'Hallo!', search: '' })
      expect(screen.queryByRole('button', { name: 'Save' })).toBeNull()
    })

    it('can be discarded', async () => {
      await draft()
      fireEvent.click(screen.getByRole('button', { name: 'Discard' }))
      expect(screen.getByText('No German version yet. Readers see English.')).toBeTruthy()
      expect(onSave).not.toHaveBeenCalled()
    })

    it.each([
      ['paused', 'AI usage for this period is used up.'],
      ['failed', 'The translation failed. Try again.'],
    ])('that is %s says so and leaves the language as it was', async (kind, message) => {
      onDraft.mockResolvedValue({ kind })
      show()
      fireEvent.click(tab('Deutsch'))
      fireEvent.click(screen.getByRole('button', { name: 'Translate with AI' }))
      await waitFor(() => expect(toastError).toHaveBeenCalledExactlyOnceWith(message))
      expect(screen.getByRole('button', { name: 'Translate with AI' })).toBeTruthy()
    })
  })

  it('cannot be changed in a language the plan holds', () => {
    show({
      languages: {
        defaultLanguage: 'en',
        extra: ['ar', 'de'],
        held: ['ar', 'de'],
        canTranslate: true,
      },
    })
    fireEvent.click(tab('العربية'))
    expect(title().disabled).toBe(true)
    fireEvent.click(tab('Deutsch'))
    expect(screen.queryByRole('button')).toBeNull()
  })
})
