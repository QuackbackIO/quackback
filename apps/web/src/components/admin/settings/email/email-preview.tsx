/**
 * The preview in an email's sheet (Settings > Email): the email rendered on
 * sample content in the workspace brand, at desktop or phone width, as the
 * email or its plain text, and "Send test to me".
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
  preview: { id: 'admin.settings.workspace.email.preview.title', defaultMessage: 'Preview' },
  sampleNote: {
    id: 'admin.settings.workspace.email.preview.sampleNote',
    defaultMessage: 'Sample content in your brand',
  },
  subject: { id: 'admin.settings.workspace.email.preview.subject', defaultMessage: 'Subject' },
  from: { id: 'admin.settings.workspace.email.preview.from', defaultMessage: 'From' },
  desktop: { id: 'admin.settings.workspace.email.preview.desktop', defaultMessage: 'Desktop' },
  phone: { id: 'admin.settings.workspace.email.preview.phone', defaultMessage: 'Phone' },
  email: { id: 'admin.settings.workspace.email.preview.email', defaultMessage: 'Email' },
  plainText: {
    id: 'admin.settings.workspace.email.preview.plainText',
    defaultMessage: 'Plain text',
  },
  width: { id: 'admin.settings.workspace.email.preview.width', defaultMessage: 'Width' },
  format: { id: 'admin.settings.workspace.email.preview.format', defaultMessage: 'Format' },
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

function Segmented<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string
  value: T
  options: readonly { value: T; label: string }[]
  onChange: (value: T) => void
}) {
  return (
    <div role="group" aria-label={label} className="inline-flex rounded-lg bg-muted p-0.5">
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          aria-pressed={value === option.value}
          onClick={() => onChange(option.value)}
          className={cn(
            'rounded-md px-2.5 py-1 text-xs font-medium text-muted-foreground transition-colors',
            'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
            value === option.value && 'bg-background text-foreground shadow-sm'
          )}
        >
          {option.label}
        </button>
      ))}
    </div>
  )
}

export function EmailPreview({
  name,
  purposes,
}: {
  /** The email's name, for the frame's title. */
  name: string
  purposes: readonly EmailPurposeId[]
}) {
  const intl = useIntl()
  const choices = previewChoices(intl, purposes)
  const [picked, setPicked] = useState(0)
  const [width, setWidth] = useState<'desktop' | 'phone'>('desktop')
  const [format, setFormat] = useState<'email' | 'text'>('email')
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

  const heading = intl.formatMessage(messages.preview)
  return (
    <section aria-label={heading} className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-col">
          <h3 className="text-sm font-medium">{heading}</h3>
          <span className="text-xs text-muted-foreground">
            {intl.formatMessage(messages.sampleNote)}
          </span>
        </div>
        {canTest && (
          <Button
            size="sm"
            variant="outline"
            onClick={() => sendTest.mutate()}
            disabled={sendTest.isPending}
          >
            {intl.formatMessage(sendTest.isPending ? messages.sending : messages.sendTest)}
          </Button>
        )}
      </div>

      {choices.length > 1 && (
        <Segmented
          label={intl.formatMessage(messages.which)}
          value={String(picked)}
          options={choices.map((c, i) => ({ value: String(i), label: c.label }))}
          onChange={(v) => setPicked(Number(v))}
        />
      )}

      <div className="flex flex-wrap items-center gap-2">
        <Segmented
          label={intl.formatMessage(messages.width)}
          value={width}
          options={[
            { value: 'desktop', label: intl.formatMessage(messages.desktop) },
            { value: 'phone', label: intl.formatMessage(messages.phone) },
          ]}
          onChange={setWidth}
        />
        <Segmented
          label={intl.formatMessage(messages.format)}
          value={format}
          options={[
            { value: 'email', label: intl.formatMessage(messages.email) },
            { value: 'text', label: intl.formatMessage(messages.plainText) },
          ]}
          onChange={setFormat}
        />
      </div>

      {preview.isError ? (
        <p className="text-sm text-muted-foreground">{intl.formatMessage(messages.failed)}</p>
      ) : !preview.data ? (
        <Skeleton className="h-[560px] w-full rounded-lg" />
      ) : (
        <div className="flex flex-col gap-2">
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
            <dt className="text-muted-foreground">{intl.formatMessage(messages.subject)}</dt>
            <dd data-testid="email-preview-subject" className="min-w-0 font-medium break-words">
              {preview.data.subject}
            </dd>
            {preview.data.from && (
              <>
                <dt className="text-muted-foreground">{intl.formatMessage(messages.from)}</dt>
                <dd className="min-w-0 break-words">{preview.data.from}</dd>
              </>
            )}
          </dl>
          <div className="flex justify-center rounded-lg border border-border bg-muted/40 p-2">
            {format === 'email' ? (
              <iframe
                title={intl.formatMessage(messages.frameTitle, { name })}
                data-testid="email-preview-frame"
                sandbox=""
                referrerPolicy="no-referrer"
                srcDoc={previewDocument(preview.data.html)}
                className={cn(
                  'h-[560px] rounded-md border-0 bg-white',
                  width === 'phone' ? 'w-[375px] max-w-full' : 'w-full'
                )}
              />
            ) : (
              <pre
                data-testid="email-preview-text"
                className={cn(
                  'h-[560px] overflow-auto rounded-md bg-background p-4 text-xs whitespace-pre-wrap',
                  width === 'phone' ? 'w-[375px] max-w-full' : 'w-full'
                )}
              >
                {preview.data.text}
              </pre>
            )}
          </div>
        </div>
      )}
    </section>
  )
}
