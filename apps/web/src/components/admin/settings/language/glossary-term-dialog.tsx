/** Adds or edits one glossary term and how it reads in each language. */
import { useState, type FormEvent } from 'react'
import { FormattedMessage, useIntl } from 'react-intl'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import type { GlossaryTerm } from '@/lib/shared/language-settings-view'
import { useLanguageNames } from './use-language-name'

const MAX_LENGTH = 100

export function GlossaryTermDialog({
  term,
  others,
  languages,
  onSave,
  onClose,
}: {
  /** The term to edit, or null for a new one. */
  term: GlossaryTerm | null
  /** The other terms, which this one cannot repeat. */
  others: readonly string[]
  languages: readonly string[]
  onSave: (term: GlossaryTerm) => Promise<void>
  onClose: () => void
}) {
  const intl = useIntl()
  const { name } = useLanguageNames()
  const [text, setText] = useState(term?.term ?? '')
  // Holds every language's translation, so one for a removed language stays.
  const [translations, setTranslations] = useState<Record<string, string>>(term?.translations ?? {})
  const [saving, setSaving] = useState(false)
  const word = text.trim()
  const repeated = others.some((other) => other.toLowerCase() === word.toLowerCase())

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (!word || repeated || saving) return
    setSaving(true)
    const filled = Object.entries(translations)
      .map(([language, value]) => [language, value.trim()] as const)
      .filter(([, value]) => value)
    // A failed save shows the shared autosave toast; the dialog stays open.
    await onSave({
      term: word,
      translations: Object.fromEntries(filled) as GlossaryTerm['translations'],
    }).catch(() => setSaving(false))
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>
            {term ? (
              <FormattedMessage
                id="admin.settings.language.glossary.editTitle"
                defaultMessage="Edit term"
              />
            ) : (
              <FormattedMessage
                id="admin.settings.language.glossary.addTitle"
                defaultMessage="Add a term"
              />
            )}
          </DialogTitle>
        </DialogHeader>
        <form onSubmit={submit} className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="glossary-term">
              <FormattedMessage id="admin.settings.language.glossary.term" defaultMessage="Term" />
            </Label>
            <Input
              id="glossary-term"
              value={text}
              onChange={(e) => setText(e.target.value)}
              maxLength={MAX_LENGTH}
              aria-invalid={repeated || undefined}
              autoFocus
            />
            {repeated && (
              <p role="alert" className="text-xs text-destructive">
                <FormattedMessage
                  id="admin.settings.language.glossary.repeated"
                  defaultMessage="This term is already listed."
                />
              </p>
            )}
          </div>
          {languages.map((language) => (
            <div key={language} className="space-y-1.5">
              <Label htmlFor={`glossary-${language}`}>
                {name(language)}{' '}
                <span className="font-normal text-muted-foreground">
                  <FormattedMessage
                    id="admin.settings.language.glossary.optional"
                    defaultMessage="optional"
                  />
                </span>
              </Label>
              <Input
                id={`glossary-${language}`}
                dir="auto"
                value={translations[language] ?? ''}
                onChange={(e) =>
                  setTranslations((prev) => ({ ...prev, [language]: e.target.value }))
                }
                maxLength={MAX_LENGTH}
              />
            </div>
          ))}
          <p className="text-sm text-muted-foreground">
            <FormattedMessage
              id="admin.settings.language.glossary.hint"
              defaultMessage="Leave the languages empty to never translate it."
            />
          </p>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose} disabled={saving}>
              {intl.formatMessage({ id: 'common.cancel', defaultMessage: 'Cancel' })}
            </Button>
            <Button type="submit" disabled={!word || repeated || saving}>
              {term ? (
                <FormattedMessage
                  id="admin.settings.language.glossary.save"
                  defaultMessage="Save"
                />
              ) : (
                <FormattedMessage
                  id="admin.settings.language.glossary.addAction"
                  defaultMessage="Add"
                />
              )}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
