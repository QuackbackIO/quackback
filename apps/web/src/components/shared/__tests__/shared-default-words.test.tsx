// @vitest-environment happy-dom
/**
 * The shared dialogs and inputs word the copy a caller leaves out in the
 * teammate's language, from the catalogue, not from an English default.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { createIntl, IntlProvider } from 'react-intl'
import de from '@/locales/de.json'
import { ConfirmDialog } from '../confirm-dialog'
import { CopyButton } from '../copy-button'
import { SecretRevealDialog } from '../secret-reveal-dialog'
import { ModalFooter } from '../modal-footer'
import { RichTextEditorEmptyState } from '@/components/ui/lazy-rich-text-editor'

afterEach(cleanup)

function inGerman(node: React.ReactNode) {
  return render(
    <IntlProvider locale="de" messages={de as Record<string, string>}>
      {node}
    </IntlProvider>
  )
}

describe('shared default words', () => {
  it('the confirm dialog words Cancel and Confirm in German', () => {
    inGerman(<ConfirmDialog open onOpenChange={() => {}} title="Titel" onConfirm={() => {}} />)
    expect(screen.getByRole('button', { name: 'Abbrechen' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Bestätigen' })).toBeTruthy()
    expect(screen.queryByText('Cancel')).toBeNull()
  })

  it('a label the caller passes still wins', () => {
    inGerman(
      <ConfirmDialog
        open
        onOpenChange={() => {}}
        title="Titel"
        confirmLabel="Sperren"
        cancelLabel="Zurück"
        onConfirm={() => {}}
      />
    )
    expect(screen.getByRole('button', { name: 'Sperren' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Zurück' })).toBeTruthy()
  })

  it('the copy button and the secret dialog word their defaults in German', () => {
    inGerman(<CopyButton value="x" />)
    expect(screen.getByLabelText('In die Zwischenablage kopieren')).toBeTruthy()
    cleanup()
    inGerman(
      <SecretRevealDialog
        open
        onOpenChange={() => {}}
        title="Erstellt"
        description="Bereit."
        secretLabel="Schlüssel"
        secretValue="qb_secret"
      />
    )
    expect(screen.getByText('Kopiere es jetzt')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Ich habe es gespeichert' })).toBeTruthy()
  })

  it('the modal footer hint and the empty editor word theirs in German', () => {
    inGerman(<ModalFooter onCancel={() => {}} submitLabel="Speichern" />)
    expect(screen.getByText('zum Speichern')).toBeTruthy()
    cleanup()
    inGerman(<RichTextEditorEmptyState />)
    expect(screen.queryByText('Write something...')).toBeNull()
  })

  it("the rail's review badge counts in each language's plural forms", () => {
    const words = (messages: Record<string, string>, locale: string, count: number) =>
      createIntl({ locale, messages }).formatMessage(
        { id: 'admin.shell.rail.waitingForReview' },
        { count }
      )
    expect(words(de as Record<string, string>, 'de', 1)).toBe('1 Beitrag wartet auf Prüfung')
    expect(words(de as Record<string, string>, 'de', 3)).toBe('3 Beiträge warten auf Prüfung')
  })

  it('without a provider the defaults stay English', () => {
    render(<ConfirmDialog open onOpenChange={() => {}} title="Title" onConfirm={() => {}} />)
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Confirm' })).toBeTruthy()
  })
})
