// @vitest-environment happy-dom
/**
 * The Status admin's no-access state reads in the teammate's language: its
 * title and the description that names the permission the role is missing.
 */
import '@testing-library/jest-dom/vitest'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { IntlProvider } from 'react-intl'
import de from '@/locales/de.json'

vi.mock('@/lib/client/hooks/use-root-context', () => ({ useHasPermission: () => false }))

const { StatusNoAccess } = await import('../status-access')

afterEach(cleanup)

function inGerman(ui: React.ReactElement) {
  return render(
    <IntlProvider locale="de" messages={de}>
      {ui}
    </IntlProvider>
  )
}

describe('the status no-access state in German', () => {
  it('names the publish permission for a view that needs it', () => {
    inGerman(<StatusNoAccess view="overview" />)
    expect(screen.getByText('Du hast keinen Zugriff darauf')).toBeInTheDocument()
    expect(
      screen.getByText(
        'Um Störungen und Wartungen zu sehen und zu verwalten, brauchst du die Berechtigung status_page.publish. Bitte einen Workspace-Admin, sie deiner Rolle hinzuzufügen.'
      )
    ).toBeInTheDocument()
  })

  it('names the manage permission for monitors and subscribers', () => {
    inGerman(<StatusNoAccess view="subscribers" />)
    expect(screen.getByText(/^Um Monitore und Abonnenten zu verwalten/)).toHaveTextContent(
      'status_page.manage'
    )
  })

  it('names both permissions for the whole status admin', () => {
    inGerman(<StatusNoAccess />)
    expect(screen.getByText('Du hast keinen Zugriff auf die Statusseite')).toBeInTheDocument()
    expect(screen.getByText(/^Für die Statusseite brauchst du/)).toHaveTextContent(
      /status_page\.publish.*status_page\.manage/
    )
    expect(screen.queryByText(/permission/)).toBeNull()
  })
})
