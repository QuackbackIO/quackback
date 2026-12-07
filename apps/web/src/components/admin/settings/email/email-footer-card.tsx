/**
 * Settings > Email > Sender, Footer card: one plain text shown at the bottom
 * of every email, above the unsubscribe and preference lines (which always
 * stay). Saved with its own button; a saved footer makes every email preview
 * read again so the sheets show it at once.
 */
import { useEffect, useState } from 'react'
import { defineMessages, useIntl } from 'react-intl'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { SettingsCard } from '@/components/admin/settings/settings-card'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { emailFooterQueries, EMAIL_FOOTER_QUERY_KEY } from '@/lib/client/queries/email-footer'
import { setEmailFooterFn } from '@/lib/server/functions/email-footer'
import { toastError } from '@/lib/client/error-notice'
import { EMAIL_FOOTER_MAX_LENGTH } from '@/lib/shared/email-footer'

const messages = defineMessages({
  title: { id: 'admin.settings.workspace.email.footer.title', defaultMessage: 'Footer' },
  label: {
    id: 'admin.settings.workspace.email.footer.label',
    defaultMessage: 'Shown at the bottom of every email',
  },
  helper: {
    id: 'admin.settings.workspace.email.footer.helper',
    defaultMessage: 'Unsubscribe links always stay.',
  },
  save: { id: 'admin.settings.workspace.email.footer.save', defaultMessage: 'Save' },
  saving: { id: 'admin.settings.workspace.email.footer.saving', defaultMessage: 'Saving…' },
  failed: {
    id: 'admin.settings.workspace.email.footer.failed',
    defaultMessage: "Couldn't save the footer",
  },
})

const count = (used: number) => `${used} / ${EMAIL_FOOTER_MAX_LENGTH}`

/** Show the count only once the text is close to the cap. */
const COUNT_FROM = Math.floor(EMAIL_FOOTER_MAX_LENGTH * 0.8)

export function EmailFooterCard() {
  const intl = useIntl()
  const queryClient = useQueryClient()
  const { data: saved } = useQuery(emailFooterQueries.get())
  const [text, setText] = useState('')
  // The text the box was last loaded or saved with, to know when it changed.
  const [loaded, setLoaded] = useState<string | null>(null)

  useEffect(() => {
    if (saved !== undefined && loaded === null) {
      setText(saved)
      setLoaded(saved)
    }
  }, [saved, loaded])

  const save = useMutation({
    mutationFn: (footer: string) => setEmailFooterFn({ data: { footer } }),
    onSuccess: (result) => {
      setText(result.footer)
      setLoaded(result.footer)
      queryClient.setQueryData(EMAIL_FOOTER_QUERY_KEY, result.footer)
      // Every cached preview was drawn with the old footer.
      void queryClient.invalidateQueries({ queryKey: ['email-preview'] })
    },
    onError: (error) => toastError(error, intl.formatMessage(messages.failed)),
  })

  const changed = loaded !== null && text.trim() !== loaded.trim()

  return (
    <SettingsCard title={intl.formatMessage(messages.title)}>
      <div className="space-y-1.5">
        <Label htmlFor="email-footer-text">{intl.formatMessage(messages.label)}</Label>
        <Textarea
          id="email-footer-text"
          value={text}
          rows={2}
          maxLength={EMAIL_FOOTER_MAX_LENGTH}
          disabled={loaded === null}
          onChange={(e) => setText(e.target.value)}
        />
        <div className="flex items-center justify-between gap-3 text-xs text-muted-foreground">
          <p>{intl.formatMessage(messages.helper)}</p>
          {text.length >= COUNT_FROM ? <span>{count(text.length)}</span> : null}
        </div>
      </div>
      <div className="mt-4 flex justify-end">
        <Button size="sm" disabled={!changed || save.isPending} onClick={() => save.mutate(text)}>
          {intl.formatMessage(save.isPending ? messages.saving : messages.save)}
        </Button>
      </div>
    </SettingsCard>
  )
}
