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
import { useMutation, useQuery } from '@tanstack/react-query'
import { toast } from 'sonner'
import { getEmailPurpose, type EmailPurposeId } from '@quackback/email/purposes'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { renderEmailPreviewFn, sendEmailTestFn } from '@/lib/server/functions/email-preview'
import { toastError } from '@/lib/client/error-notice'
import { cn } from '@/lib/shared/utils'

const messages = {
  preview: 'Preview',
  sampleNote: 'Sample content in your brand',
  subject: 'Subject',
  from: 'From',
  desktop: 'Desktop',
  phone: 'Phone',
  email: 'Email',
  plainText: 'Plain text',
  width: 'Width',
  format: 'Format',
  which: 'Which email',
  frameTitle: (name: string) => `Preview of ${name}`,
  sendTest: 'Send test to me',
  sending: 'Sending…',
  sentTo: (to: string) => `Sent to ${to}`,
  failed: "Couldn't load the preview",
  sendFailed: "Couldn't send the test",
  refusals: {
    EMAIL_NOT_CONFIGURED: 'No sending address is set up, so nothing was sent.',
    RATE_LIMITED: 'You can send 10 tests an hour. Try again later.',
    NO_ADDRESS: 'Your account has no email address to send to.',
    NOT_SENT: 'The test was not sent. Try again.',
  },
}

/** One email a sheet can preview: a purpose and one of its templates. */
export interface PreviewChoice {
  purposeId: EmailPurposeId
  templateIndex: number
  label: string
}

/** What tells the templates of one row apart, where a row has several. */
const CHOICE_LABELS: Partial<Record<EmailPurposeId, readonly string[]>> = {
  'status.incident_or_maintenance': ['Incident', 'Maintenance'],
  'tickets.resolved': ['Customer'],
  'tickets.resolved_watching': ['Team'],
  'support.team_reply': ['Conversation', 'Ticket'],
  'tickets.assigned': ['To a teammate', 'To a team'],
}

/** Every email a row sends, one per purpose and template, in registry order. */
export function previewChoices(purposes: readonly EmailPurposeId[]): PreviewChoice[] {
  return purposes.flatMap((purposeId) =>
    getEmailPurpose(purposeId).templates.map((template, templateIndex) => ({
      purposeId,
      templateIndex,
      label: CHOICE_LABELS[purposeId]?.[templateIndex] ?? template.emailType,
    }))
  )
}

/**
 * The email's HTML as the frame's document: links open nothing (a new tab the
 * sandbox refuses), and nothing but images and inline styles may load.
 */
export function previewDocument(html: string): string {
  const head =
    '<base target="_blank">' +
    '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; ' +
    "img-src https: http: data:; style-src 'unsafe-inline'; font-src https: data:\">"
  const at = html.search(/<head[^>]*>/i)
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
  const choices = previewChoices(purposes)
  const [picked, setPicked] = useState(0)
  const [width, setWidth] = useState<'desktop' | 'phone'>('desktop')
  const [format, setFormat] = useState<'email' | 'text'>('email')
  const choice = choices[picked] ?? choices[0]!
  const data = { purposeId: choice.purposeId, templateIndex: choice.templateIndex }

  const preview = useQuery({
    queryKey: ['email-preview', data.purposeId, data.templateIndex],
    queryFn: () => renderEmailPreviewFn({ data }),
    staleTime: 60_000,
  })

  const sendTest = useMutation({
    mutationFn: () => sendEmailTestFn({ data }),
    onSuccess: (result) => {
      if (result.ok) toast.success(messages.sentTo(result.to))
      else toast.error(messages.refusals[result.code])
    },
    onError: (error) => toastError(error, messages.sendFailed),
  })

  return (
    <section aria-label={messages.preview} className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-col">
          <h3 className="text-sm font-medium">{messages.preview}</h3>
          <span className="text-xs text-muted-foreground">{messages.sampleNote}</span>
        </div>
        <Button
          size="sm"
          variant="outline"
          onClick={() => sendTest.mutate()}
          disabled={sendTest.isPending}
        >
          {sendTest.isPending ? messages.sending : messages.sendTest}
        </Button>
      </div>

      {choices.length > 1 && (
        <Segmented
          label={messages.which}
          value={String(picked)}
          options={choices.map((c, i) => ({ value: String(i), label: c.label }))}
          onChange={(v) => setPicked(Number(v))}
        />
      )}

      <div className="flex flex-wrap items-center gap-2">
        <Segmented
          label={messages.width}
          value={width}
          options={[
            { value: 'desktop', label: messages.desktop },
            { value: 'phone', label: messages.phone },
          ]}
          onChange={setWidth}
        />
        <Segmented
          label={messages.format}
          value={format}
          options={[
            { value: 'email', label: messages.email },
            { value: 'text', label: messages.plainText },
          ]}
          onChange={setFormat}
        />
      </div>

      {preview.isError ? (
        <p className="text-sm text-muted-foreground">{messages.failed}</p>
      ) : !preview.data ? (
        <Skeleton className="h-[560px] w-full rounded-lg" />
      ) : (
        <div className="flex flex-col gap-2">
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
            <dt className="text-muted-foreground">{messages.subject}</dt>
            <dd data-testid="email-preview-subject" className="min-w-0 font-medium break-words">
              {preview.data.subject}
            </dd>
            {preview.data.from && (
              <>
                <dt className="text-muted-foreground">{messages.from}</dt>
                <dd className="min-w-0 break-words">{preview.data.from}</dd>
              </>
            )}
          </dl>
          <div className="flex justify-center rounded-lg border border-border bg-muted/40 p-2">
            {format === 'email' ? (
              <iframe
                title={messages.frameTitle(name)}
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
