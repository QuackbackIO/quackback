/**
 * The preview in an email's sheet (Settings > Email): the email rendered on
 * sample content in the workspace brand, under its subject and sender as an
 * inbox shows them, with "Send test to me".
 *
 * The rendered email is shown in a fully sandboxed frame: no scripts, no
 * same-origin access, no navigation out (links open nothing), and a content
 * policy that loads only images and inline styles. Loaded only when a sheet
 * first opens, with its server functions, so the Emails tab pays nothing.
 */
import { useState } from 'react'
import { defineMessages, useIntl, type MessageDescriptor } from 'react-intl'
import { useMutation, useQuery } from '@tanstack/react-query'
import { toast } from 'sonner'
import type { EmailPurposeId } from '@quackback/email/purposes'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { renderEmailPreviewFn, sendEmailTestFn } from '@/lib/server/functions/email-preview'
import { toastError } from '@/lib/client/error-notice'
import { usePermissions } from '@/lib/client/hooks/use-root-context'
import { cn } from '@/lib/shared/utils'
import { canTestEmail, previewChoices } from './email-rows'

const messages = {
  which: { id: 'admin.settings.workspace.email.preview.which', defaultMessage: 'Which email' },
  frameTitle: {
    id: 'admin.settings.workspace.email.preview.frameTitle',
    defaultMessage: 'Preview of {name}',
  },
  sendTest: {
    id: 'admin.settings.workspace.email.preview.sendTest',
    defaultMessage: 'Send test to me',
  },
  sending: { id: 'admin.settings.workspace.email.preview.sending', defaultMessage: 'Sending…' },
  sentTo: { id: 'admin.settings.workspace.email.preview.sentTo', defaultMessage: 'Sent to {to}' },
  failed: {
    id: 'admin.settings.workspace.email.preview.failed',
    defaultMessage: "Couldn't load the preview",
  },
  sendFailed: {
    id: 'admin.settings.workspace.email.preview.sendFailed',
    defaultMessage: "Couldn't send the test",
  },
} satisfies Record<string, MessageDescriptor>

/** Why a test was not sent, by the server's refusal code. */
const REFUSALS = defineMessages({
  FORBIDDEN: {
    id: 'admin.settings.workspace.email.preview.refusal.forbidden',
    defaultMessage: 'You can send a test only of an email you can turn on or off.',
  },
  EMAIL_NOT_CONFIGURED: {
    id: 'admin.settings.workspace.email.preview.refusal.notConfigured',
    defaultMessage: 'No sending address is set up, so nothing was sent.',
  },
  RATE_LIMITED: {
    id: 'admin.settings.workspace.email.preview.refusal.rateLimited',
    defaultMessage: 'You can send 10 tests an hour. Try again later.',
  },
  NO_ADDRESS: {
    id: 'admin.settings.workspace.email.preview.refusal.noAddress',
    defaultMessage: 'Your account has no email address to send to.',
  },
  NOT_SENT: {
    id: 'admin.settings.workspace.email.preview.refusal.notSent',
    defaultMessage: 'The test was not sent. Try again.',
  },
})

/**
 * The email's HTML as the frame's document: links open nothing (a new tab the
 * sandbox refuses), and nothing but images and inline styles may load.
 */
export function previewDocument(html: string): string {
  // http-equiv names are case-insensitive; lowercase keeps the markup apart from copy.
  const head =
    '<base target="_blank">' +
    '<meta http-equiv="content-security-policy" content="default-src \'none\'; ' +
    "img-src https: http: data:; style-src 'unsafe-inline'; font-src https: data:\">"
  const at = html.search(/<head(\s[^>]*)?>/i)
  if (at === -1) return `<!doctype html><html><head>${head}</head><body>${html}</body></html>`
  const end = html.indexOf('>', at) + 1
  return html.slice(0, end) + head + html.slice(end)
}

function Segmented({
  label,
  value,
  options,
  onChange,
}: {
  label: string
  value: number
  options: readonly string[]
  onChange: (value: number) => void
}) {
  return (
    <div role="group" aria-label={label} className="inline-flex rounded-lg bg-muted p-0.5">
      {options.map((option, i) => (
        <button
          key={option}
          type="button"
          aria-pressed={value === i}
          onClick={() => onChange(i)}
          className={cn(
            'rounded-md px-2.5 py-1 text-xs font-medium text-muted-foreground transition-colors',
            'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
            value === i && 'bg-background text-foreground shadow-sm'
          )}
        >
          {option}
        </button>
      ))}
    </div>
  )
}

export function EmailPreview({
  name,
  audience,
  purposes,
}: {
  /** The email's name, for the frame's title. */
  name: string
  /** Who gets it, beside the sender. */
  audience: string
  purposes: readonly EmailPurposeId[]
}) {
  const intl = useIntl()
  const choices = previewChoices(intl, purposes)
  const [picked, setPicked] = useState(0)
  const choice = choices[picked] ?? choices[0]!
  const permissions = usePermissions()
  const canTest = canTestEmail(choice.purposeId, (p) => permissions.has(p))
  const data = { purposeId: choice.purposeId, templateIndex: choice.templateIndex }

  const preview = useQuery({
    queryKey: ['email-preview', data.purposeId, data.templateIndex],
    queryFn: () => renderEmailPreviewFn({ data }),
    staleTime: 60_000,
  })

  const sendTest = useMutation({
    mutationFn: () => sendEmailTestFn({ data }),
    onSuccess: (result) => {
      if (result.ok) toast.success(intl.formatMessage(messages.sentTo, { to: result.to }))
      else toast.error(intl.formatMessage(REFUSALS[result.code]))
    },
    onError: (error) => toastError(error, intl.formatMessage(messages.sendFailed)),
  })

  return (
    <>
      <div className="flex flex-col items-start gap-0.5 px-5 py-3.5">
        {preview.data ? (
          <p data-testid="email-preview-subject" className="text-sm font-semibold break-words">
            {preview.data.subject}
          </p>
        ) : preview.isError ? null : (
          <Skeleton className="h-5 w-64 max-w-full" />
        )}
        <p className="max-w-full text-[13px] break-words text-muted-foreground">
          {preview.data?.from && (
            <>
              <bdi data-testid="email-preview-from">{preview.data.from}</bdi>
              {' · '}
            </>
          )}
          {audience}
        </p>
        {choices.length > 1 && (
          <div className="pt-2">
            <Segmented
              label={intl.formatMessage(messages.which)}
              value={picked}
              options={choices.map((c) => c.label)}
              onChange={setPicked}
            />
          </div>
        )}
      </div>

      {/* The email takes the rest of the sheet and is the only thing that scrolls,
          until a very short screen leaves it too little room. */}
      <div className="ph-no-capture flex min-h-72 flex-1 flex-col border-y border-border/60">
        {preview.isError ? (
          <p className="px-5 py-4 text-sm text-muted-foreground">
            {intl.formatMessage(messages.failed)}
          </p>
        ) : !preview.data ? (
          <Skeleton className="flex-1 rounded-none" />
        ) : (
          <iframe
            title={intl.formatMessage(messages.frameTitle, { name })}
            data-testid="email-preview-frame"
            sandbox=""
            referrerPolicy="no-referrer"
            srcDoc={previewDocument(preview.data.html)}
            className="min-h-0 w-full flex-1 border-0 bg-white"
          />
        )}
      </div>

      {canTest && (
        <div className="flex justify-end px-5 py-3">
          <Button
            size="sm"
            variant="outline"
            onClick={() => sendTest.mutate()}
            disabled={sendTest.isPending}
          >
            {intl.formatMessage(sendTest.isPending ? messages.sending : messages.sendTest)}
          </Button>
        </div>
      )}
    </>
  )
}
