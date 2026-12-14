/**
 * The link in a status subscription's confirmation email.
 *
 * Opening it changes nothing: mail scanners open every link in a message, so
 * the page only reads what the link would subscribe to and asks first. The
 * subscription is made on the button.
 */
import { useState } from 'react'
import { createFileRoute, Link } from '@tanstack/react-router'
import { z } from 'zod'
import { FormattedMessage, useIntl, type MessageDescriptor } from 'react-intl'
import { CheckCircleIcon, EnvelopeIcon, XCircleIcon } from '@heroicons/react/24/outline'
import { Button } from '@/components/ui/button'
import { AreaMessages } from '@/components/shared/area-messages'
import { DEFAULT_LOCALE, loadAreaMessages } from '@/lib/shared/i18n'
import { confirmStatusSubscriptionFn } from '@/lib/server/functions/status-subscriptions'
import type { previewStatusSubscriptionConfirmFn } from '@/lib/server/functions/status-subscriptions'

const searchSchema = z.object({ token: z.string().optional() })

type Preview = Awaited<ReturnType<typeof previewStatusSubscriptionConfirmFn>>
type Outcome = Awaited<ReturnType<typeof confirmStatusSubscriptionFn>>['state']

/** A token the server could have minted: 32 random bytes, base64url. */
function plausibleToken(token: string | undefined): token is string {
  return !!token && /^[A-Za-z0-9_-]{16,128}$/.test(token)
}

export const Route = createFileRoute('/_portal/status/confirm')({
  validateSearch: searchSchema,
  loaderDeps: ({ search }) => ({ token: search.token }),
  loader: async ({ context, deps }) => {
    const messagesPromise = loadAreaMessages(context.visitorLocale ?? DEFAULT_LOCALE, 'statusPage')
    // Loaded here, not imported above, so the status subscription functions
    // stay out of every page's script.
    let preview: Preview = { state: 'invalid' }
    if (plausibleToken(deps.token)) {
      const { previewStatusSubscriptionConfirmFn: previewFn } =
        await import('@/lib/server/functions/status-subscriptions')
      preview = await previewFn({ data: { token: deps.token } })
    }
    return { preview, token: deps.token ?? null, messages: await messagesPromise }
  },
  head: () => ({ meta: [{ name: 'robots', content: 'noindex' }] }),
  component: StatusConfirmRoute,
})

function StatusConfirmRoute() {
  const { messages } = Route.useLoaderData()
  return (
    <AreaMessages area="statusPage" messages={messages}>
      <div className="mx-auto w-full max-w-md px-4 py-16 text-center">
        <StatusConfirmPage />
      </div>
    </AreaMessages>
  )
}

const OUTCOME_COPY: Record<
  Exclude<Outcome, 'confirmed'>,
  { title: MessageDescriptor; body: MessageDescriptor }
> = {
  invalid: {
    title: {
      id: 'portal.status.subscribeConfirm.invalidTitle',
      defaultMessage: 'This link does not work',
    },
    body: {
      id: 'portal.status.subscribeConfirm.invalidBody',
      defaultMessage: 'Subscribe again from the status page to get a new link.',
    },
  },
  expired: {
    title: {
      id: 'portal.status.subscribeConfirm.expiredTitle',
      defaultMessage: 'This link has expired',
    },
    body: {
      id: 'portal.status.subscribeConfirm.expiredBody',
      defaultMessage: 'Links work for 24 hours. Subscribe again from the status page.',
    },
  },
  used: {
    title: {
      id: 'portal.status.subscribeConfirm.usedTitle',
      defaultMessage: 'Already confirmed',
    },
    body: {
      id: 'portal.status.subscribeConfirm.usedBody',
      defaultMessage: 'This subscription is confirmed. You can close this page.',
    },
  },
  incident_ended: {
    title: {
      id: 'portal.status.subscribeConfirm.endedTitle',
      defaultMessage: 'This incident has ended',
    },
    body: {
      id: 'portal.status.subscribeConfirm.endedBody',
      defaultMessage:
        'There are no more updates to send. Subscribe from the status page to hear about the next one.',
    },
  },
  full: {
    title: {
      id: 'portal.status.subscribeConfirm.fullTitle',
      defaultMessage: "Can't subscribe right now",
    },
    body: {
      id: 'portal.status.subscribeConfirm.fullBody',
      defaultMessage: "This status page isn't taking new subscribers right now. Try again later.",
    },
  },
  unavailable: {
    title: {
      id: 'portal.status.subscribeConfirm.unavailableTitle',
      defaultMessage: 'Status page not available',
    },
    body: {
      id: 'portal.status.subscribeConfirm.unavailableBody',
      defaultMessage: "This status page isn't available right now.",
    },
  },
}

function StatusConfirmPage() {
  const intl = useIntl()
  const { preview, token } = Route.useLoaderData()
  const [outcome, setOutcome] = useState<Outcome | null>(null)
  const [working, setWorking] = useState(false)
  const [failed, setFailed] = useState(false)

  if (outcome === 'confirmed') {
    return (
      <Result icon="confirmed">
        <h1 className="text-xl font-semibold">
          <FormattedMessage
            id="portal.status.subscribeConfirm.doneTitle"
            defaultMessage="You're subscribed"
          />
        </h1>
        <p role="status" className="text-sm text-muted-foreground">
          {preview.state === 'confirm' ? (
            <>
              <ConfirmedScope preview={preview} />{' '}
              <FormattedMessage
                id="portal.status.confirmedScope.leave"
                defaultMessage="Every email has a link to unsubscribe."
              />
            </>
          ) : (
            <FormattedMessage
              id="portal.status.subscribeConfirm.doneBody"
              defaultMessage="We'll email you when there's news. Every email has a link to unsubscribe."
            />
          )}
        </p>
        <BackToStatus />
      </Result>
    )
  }
  const problem = outcome ?? (preview.state === 'confirm' ? null : preview.state)
  if (problem || preview.state !== 'confirm' || !token) {
    const copy = OUTCOME_COPY[problem ?? 'invalid']
    return (
      <Result icon={problem === 'used' ? 'done' : 'error'}>
        <h1 className="text-xl font-semibold">{intl.formatMessage(copy.title)}</h1>
        <p className="text-sm text-muted-foreground">{intl.formatMessage(copy.body)}</p>
        <BackToStatus />
      </Result>
    )
  }

  async function confirm() {
    setWorking(true)
    setFailed(false)
    try {
      const result = await confirmStatusSubscriptionFn({ data: { token: token! } })
      setOutcome(result.state)
    } catch {
      setFailed(true)
    } finally {
      setWorking(false)
    }
  }

  return (
    <Result icon="ask">
      <h1 className="text-xl font-semibold">
        <FormattedMessage
          id="portal.status.subscribeConfirm.title"
          defaultMessage="Confirm your subscription"
        />
      </h1>
      <p className="text-sm text-muted-foreground">
        <ScopeLine preview={preview} />
      </p>
      {failed && (
        <p role="alert" className="text-sm text-destructive">
          <FormattedMessage
            id="portal.status.subscribeConfirm.failed"
            defaultMessage="Could not confirm. Please try again."
          />
        </p>
      )}
      <div className="flex justify-center">
        <Button onClick={confirm} disabled={working}>
          <FormattedMessage
            id="portal.status.subscribeConfirm.button"
            defaultMessage="Confirm subscription"
          />
        </Button>
      </div>
    </Result>
  )
}

function ScopeLine({ preview }: { preview: Extract<Preview, { state: 'confirm' }> }) {
  const email = <span className="font-medium text-foreground">{preview.email}</span>
  if (preview.scope === 'incident') {
    return (
      <FormattedMessage
        id="portal.status.subscribeConfirm.incident"
        defaultMessage="{email} will get each update about {incident}."
        values={{ email, incident: <span className="font-medium">{preview.incidentTitle}</span> }}
      />
    )
  }
  if (preview.scope === 'components') {
    return (
      <FormattedMessage
        id="portal.status.subscribeConfirm.components"
        defaultMessage="{email} will get incidents and maintenance for: {services}."
        values={{ email, services: preview.componentNames.join(', ') }}
      />
    )
  }
  return (
    <FormattedMessage
      id="portal.status.subscribeConfirm.page"
      defaultMessage="{email} will get every incident and scheduled maintenance."
      values={{ email }}
    />
  )
}

function ConfirmedScope({ preview }: { preview: Extract<Preview, { state: 'confirm' }> }) {
  if (preview.scope === 'incident')
    return (
      <FormattedMessage
        id="portal.status.confirmedScope.incident"
        defaultMessage="You’ll get updates about {incident}."
        values={{ incident: <bdi>{preview.incidentTitle}</bdi> }}
      />
    )
  if (preview.scope === 'components')
    return (
      <FormattedMessage
        id="portal.status.confirmedScope.services"
        defaultMessage="You’ll get incident and maintenance emails for {services}."
        values={{ services: preview.componentNames.join(', ') }}
      />
    )
  return (
    <FormattedMessage
      id="portal.status.confirmedScope.all"
      defaultMessage="You’ll get every incident and scheduled maintenance email."
    />
  )
}
function Result({
  icon,
  children,
}: {
  icon: 'confirmed' | 'ask' | 'done' | 'error'
  children: React.ReactNode
}) {
  const Icon = icon === 'done' ? CheckCircleIcon : icon === 'error' ? XCircleIcon : EnvelopeIcon
  return (
    <div className="flex flex-col items-center gap-3">
      {icon === 'confirmed' ? (
        <svg
          className="w-16"
          aria-hidden="true"
          viewBox="0 0 96 78"
          fill="none"
          stroke="#141414"
          strokeWidth="3"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <rect x="9" y="16" width="70" height="48" rx="6" fill="#fffdf5" />
          <path d="M12 20 44 44 76 20M12 61l23-22m41 22L53 39" />
          <circle cx="71" cy="51" r="19" fill="var(--primary)" />
          <path stroke="var(--primary-foreground)" d="m61 51 7 7 13-14" />
        </svg>
      ) : (
        <Icon className="h-10 w-10 text-muted-foreground" aria-hidden />
      )}
      {children}
    </div>
  )
}

function BackToStatus() {
  return (
    <Link to="/status" className="text-sm underline underline-offset-4 hover:text-foreground">
      <FormattedMessage
        id="portal.status.subscribeConfirm.back"
        defaultMessage="Go to the status page"
      />
    </Link>
  )
}
