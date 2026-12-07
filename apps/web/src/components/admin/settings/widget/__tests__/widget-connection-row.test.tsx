// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { IntlProvider } from 'react-intl'
import de from '@/locales/de.json'
import { renderInEnglish } from '@/test/english-intl'
import { WidgetConnectionRow } from '../widget-connection-row'

afterEach(cleanup)

const base = {
  hasWidgetInstalled: true,
  widgetOriginHost: 'app.example.com',
  widgetLastDetectedAt: new Date().toISOString(),
  widgetSdkNeedsUpdate: false,
}

describe('WidgetConnectionRow', () => {
  it('shows a Connected badge when the widget is on the site and visible', () => {
    renderInEnglish(<WidgetConnectionRow label="Install status" status={base} enabled />)
    expect(screen.getByText('Install status')).toBeTruthy()
    expect(screen.getByText('Connected')).toBeTruthy()
    expect(screen.getByText(/First request came from app\.example\.com/)).toBeTruthy()
    expect(screen.getByText(/Last detected/)).toBeTruthy()
  })

  it('flags an installed widget that is hidden as needing attention', () => {
    renderInEnglish(<WidgetConnectionRow label="Install status" status={base} enabled={false} />)
    expect(screen.getByText('Needs attention')).toBeTruthy()
    expect(screen.queryByText('Connected')).toBeNull()
  })

  it('flags an outdated embed as needing attention', () => {
    renderInEnglish(
      <WidgetConnectionRow
        label="Install status"
        status={{ ...base, widgetSdkNeedsUpdate: true, widgetSdkVersion: '0.1.0' }}
        enabled
      />
    )
    expect(screen.getByText('Needs attention')).toBeTruthy()
  })

  it('shows no badge before the widget is seen', () => {
    renderInEnglish(
      <WidgetConnectionRow label="Install status" status={{ hasWidgetInstalled: false }} enabled />
    )
    expect(screen.queryByText('Connected')).toBeNull()
    expect(screen.queryByText('Needs attention')).toBeNull()
    expect(screen.getByText(/Not on your site yet/)).toBeTruthy()
  })

  it('says it is waiting when asked to', () => {
    renderInEnglish(
      <WidgetConnectionRow
        label="Widget connection"
        status={{ hasWidgetInstalled: false }}
        enabled
        waiting
      />
    )
    expect(screen.getByText('Waiting for the widget to load…')).toBeTruthy()
  })
})

describe('WidgetConnectionRow in the teammate language', () => {
  function inGerman(ui: React.ReactElement) {
    return render(
      <IntlProvider locale="de" messages={de}>
        {ui}
      </IntlProvider>
    )
  }

  it('words where the first request came from, the hidden hint and the last seen time', () => {
    inGerman(
      <WidgetConnectionRow
        label="Installationsstatus"
        status={{ ...base, widgetLastDetectedAt: new Date(Date.now() - 5 * 60_000).toISOString() }}
        enabled={false}
      />
    )
    expect(
      screen.getByText(
        /Die erste Anfrage kam von app\.example\.com\. Schalte „Auf deiner Website anzeigen“ ein/
      )
    ).toBeTruthy()
    expect(screen.getByText(/Zuletzt erkannt/)).toBeTruthy()
    expect(screen.getByText('vor 5 Minuten')).toBeTruthy()
  })

  it('words an outdated embed with both versions', () => {
    inGerman(
      <WidgetConnectionRow
        label="Installationsstatus"
        status={{
          ...base,
          widgetSdkNeedsUpdate: true,
          widgetSdkVersion: '0.1.0',
          currentWidgetSdkVersion: '0.1.7',
        }}
        enabled
      />
    )
    expect(
      screen.getByText(/Installiertes SDK 0\.1\.0\. Aktualisiere dein Embed auf 0\.1\.7\./)
    ).toBeTruthy()
  })
})
