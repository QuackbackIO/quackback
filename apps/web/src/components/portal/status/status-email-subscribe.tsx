import { useState, type FormEvent, type ReactNode } from 'react'
import { useMutation } from '@tanstack/react-query'
import { FormattedMessage, useIntl, type IntlShape } from 'react-intl'
import { EnvelopeIcon } from '@heroicons/react/24/outline'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { requestStatusEmailSubscriptionFn } from '@/lib/server/functions/status-subscriptions'
import type { StatusComponentId, StatusIncidentId } from '@quackback/ids'

/** What an email subscription asks for. */
export type EmailSubscribeTarget =
  | { scope: 'page' }
  | { scope: 'components'; componentIds: StatusComponentId[] }
  | { scope: 'incident'; incidentId: StatusIncidentId }

/** Why asking failed, in the visitor's words. Never says whether the address is known. */
function requestErrorMessage(intl: IntlShape, error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code
  if (code === 'RATE_LIMITED') {
    return intl.formatMessage({
      id: 'portal.status.subscribeEmail.rateLimited',
      defaultMessage: 'Too many requests. Please try again later.',
    })
  }
  if (code === 'STATUS_EMAIL_UPDATES_OFF') {
    return intl.formatMessage({
      id: 'portal.status.subscribeEmail.off',
      defaultMessage: "This status page isn't sending email updates right now.",
    })
  }
  if (code === 'STATUS_INCIDENT_ENDED') {
    return intl.formatMessage({
      id: 'portal.status.subscribeEmail.incidentEnded',
      defaultMessage: 'This incident has already ended.',
    })
  }
  return intl.formatMessage({
    id: 'portal.status.subscribe.error',
    defaultMessage: 'Could not subscribe. Please try again.',
  })
}

/**
 * Ask for an email subscription. Resolves the same way for every address:
 * the confirmation link is the only proof the address works.
 */
export function useEmailSubscribe() {
  const intl = useIntl()
  const mutation = useMutation({
    mutationFn: (input: { email: string; target: EmailSubscribeTarget }) =>
      requestStatusEmailSubscriptionFn({
        data: {
          email: input.email,
          scope: input.target.scope,
          componentIds: input.target.scope === 'components' ? input.target.componentIds : undefined,
          incidentId: input.target.scope === 'incident' ? input.target.incidentId : undefined,
        },
      }),
  })
  return {
    ...mutation,
    errorMessage: mutation.error ? requestErrorMessage(intl, mutation.error) : null,
  }
}

/** The email field of a subscribe form. */
export function StatusEmailField({
  id,
  value,
  onChange,
  autoFocus,
}: {
  id: string
  value: string
  onChange: (value: string) => void
  autoFocus?: boolean
}) {
  const intl = useIntl()
  return (
    <div className="space-y-1.5">
      <label htmlFor={id} className="text-sm font-medium">
        {intl.formatMessage({ id: 'portal.status.subscribeEmail.label', defaultMessage: 'Email' })}
      </label>
      <Input
        id={id}
        type="email"
        autoComplete="email"
        required
        autoFocus={autoFocus}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={intl.formatMessage({
          id: 'portal.status.subscribeEmail.placeholder',
          defaultMessage: 'you@example.com',
        })}
      />
    </div>
  )
}

/** Shown once the confirmation email is on its way. */
export function StatusCheckEmailNotice({ email, onDone }: { email: string; onDone: () => void }) {
  return (
    <div className="flex flex-col items-center gap-3 py-2 text-center" role="status">
      <EnvelopeIcon className="h-8 w-8 text-muted-foreground" aria-hidden />
      <p className="text-base font-semibold">
        <FormattedMessage
          id="portal.status.subscribeEmail.sentTitle"
          defaultMessage="Check your email"
        />
      </p>
      <p className="text-sm text-muted-foreground">
        <FormattedMessage
          id="portal.status.subscribeEmail.sentBody"
          defaultMessage="We sent a link to {email}. Open it to confirm. You won't get updates until you do."
          values={{ email: <span className="font-medium text-foreground">{email}</span> }}
        />
      </p>
      <Button variant="outline" onClick={onDone}>
        <FormattedMessage id="portal.status.subscribeEmail.done" defaultMessage="Done" />
      </Button>
    </div>
  )
}

/** An error line under a subscribe form. */
export function StatusSubscribeError({ children }: { children: ReactNode }) {
  return (
    <p role="alert" className="text-sm text-destructive">
      {children}
    </p>
  )
}

/**
 * "Get updates for this incident": follow one open incident by email, with
 * the same confirmation link as every email subscription.
 */
export function StatusIncidentFollowButton({
  incidentId,
  defaultEmail,
}: {
  incidentId: StatusIncidentId
  defaultEmail?: string | null
}) {
  const intl = useIntl()
  const [open, setOpen] = useState(false)
  const [email, setEmail] = useState(defaultEmail ?? '')
  const [sentTo, setSentTo] = useState<string | null>(null)
  const request = useEmailSubscribe()

  function close() {
    setOpen(false)
    setSentTo(null)
    request.reset()
  }

  function submit(e: FormEvent) {
    e.preventDefault()
    const address = email.trim()
    if (!address) return
    request.mutate(
      { email: address, target: { scope: 'incident', incidentId } },
      { onSuccess: () => setSentTo(address) }
    )
  }

  const title = intl.formatMessage({
    id: 'portal.status.incidentDetail.follow.cta',
    defaultMessage: 'Get updates for this incident',
  })

  return (
    <>
      <Button variant="outline" size="sm" className="shrink-0" onClick={() => setOpen(true)}>
        {title}
      </Button>
      <Dialog open={open} onOpenChange={(next) => (next ? setOpen(true) : close())}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            <DialogDescription>
              {intl.formatMessage({
                id: 'portal.status.incidentDetail.follow.description',
                defaultMessage:
                  "We'll email you each update about this incident until it's resolved.",
              })}
            </DialogDescription>
          </DialogHeader>
          {sentTo ? (
            <StatusCheckEmailNotice email={sentTo} onDone={close} />
          ) : (
            <form onSubmit={submit} className="space-y-4">
              <StatusEmailField
                id="status-incident-follow-email"
                value={email}
                onChange={setEmail}
                autoFocus
              />
              {request.errorMessage && (
                <StatusSubscribeError>{request.errorMessage}</StatusSubscribeError>
              )}
              <DialogFooter>
                <Button type="submit" disabled={request.isPending || !email.trim()}>
                  {intl.formatMessage({
                    id: 'portal.status.incidentDetail.follow.submit',
                    defaultMessage: 'Get updates',
                  })}
                </Button>
              </DialogFooter>
            </form>
          )}
        </DialogContent>
      </Dialog>
    </>
  )
}
