// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest'
import { createIntl, IntlProvider } from 'react-intl'
import { renderToStaticMarkup } from 'react-dom/server'
import { render } from '@testing-library/react'
import de from '@/locales/de.json'
import ar from '@/locales/ar.json'
import { englishIntl } from '@/test/english-intl'

vi.mock('@tanstack/react-router', () => ({
  useSearch: () => ({}),
  useRouter: () => ({ invalidate: () => {}, navigate: () => {} }),
  useNavigate: () => () => {},
  Link: ({ children }: { children: unknown }) => children,
}))

const { INTEGRATION_SETTINGS } = await import('../integration-settings-registry')
const { setupCopy } = await import('../provider-setup')

const german = createIntl({ locale: 'de', messages: de })
const arabic = createIntl({ locale: 'ar', messages: ar })

function stepText(
  intl: typeof german,
  messages: Record<string, string>,
  step: React.ReactNode
): string {
  const { container, unmount } = render(
    <IntlProvider locale={intl.locale} messages={messages}>
      {step}
    </IntlProvider>
  )
  const text = container.textContent ?? ''
  unmount()
  return text
}

describe("a provider's not-connected copy", () => {
  it('words the line under the title as the catalogue describes the provider', () => {
    const drifted = Object.entries(INTEGRATION_SETTINGS)
      .filter(
        ([, entry]) => englishIntl.formatMessage(entry.setup.summary) !== entry.catalog.description
      )
      .map(([type]) => type)
    expect(drifted).toEqual([])
  })

  it.each([
    ['de', german, de],
    ['ar', arabic, ar],
  ] as const)('reads in %s for every provider', (_locale, intl, messages) => {
    const english: string[] = []
    for (const [type, entry] of Object.entries(INTEGRATION_SETTINGS)) {
      const name = entry.catalog.name
      const en = setupCopy(englishIntl, entry.setup, name)
      const there = setupCopy(intl, entry.setup, name)
      if (there.title === en.title) english.push(`${type}: title`)
      if (there.description === en.description) english.push(`${type}: description`)
      if (intl.formatMessage(entry.setup.summary) === entry.catalog.description) {
        english.push(`${type}: summary`)
      }
      there.steps.forEach((step, i) => {
        if (stepText(intl, messages, step) === stepText(englishIntl, {}, en.steps[i])) {
          english.push(`${type}: step ${i + 1}`)
        }
      })
    }
    expect(english).toEqual([])
  })

  it('keeps what a teammate clicks bold in a translated step', () => {
    const steps = setupCopy(german, INTEGRATION_SETTINGS.asana.setup, 'Asana').steps
    expect(
      renderToStaticMarkup(
        <IntlProvider locale="de" messages={de}>
          {steps[0]}
        </IntlProvider>
      )
    ).toContain('<span class="font-medium text-foreground">Asana verbinden</span>')
  })
})
