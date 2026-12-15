import { createContext, useContext, useId, useState, type ReactNode } from 'react'
import { useIntl } from 'react-intl'
import { ChevronDownIcon, ChevronRightIcon } from '@heroicons/react/24/outline'

const titles = {
  destination: {
    id: 'admin.settings.integrations.area.destination',
    defaultMessage: 'Destination',
  },
  feedback: { id: 'admin.nav.feedback', defaultMessage: 'Feedback' },
  support: { id: 'admin.nav.support', defaultMessage: 'Support' },
  status: { id: 'admin.nav.status', defaultMessage: 'Status' },
  changelog: { id: 'admin.nav.changelog', defaultMessage: 'Changelog' },
  users: { id: 'admin.nav.users', defaultMessage: 'Users' },
  about: { id: 'admin.settings.integrations.area.about', defaultMessage: 'About this integration' },
  connection: {
    id: 'admin.settings.integrations.area.connection',
    defaultMessage: 'Connection settings',
  },
}

export const DirectorySearch = createContext<string | undefined>(undefined)

/** Keep controls mounted across disclosure changes so their edit state and
 * destination queries survive, without calling any of their save handlers. */
export function IntegrationSection({
  area,
  summary,
  children,
  initiallyOpen,
}: {
  area: keyof typeof titles
  summary: string
  children: ReactNode
  initiallyOpen?: boolean
}) {
  const intl = useIntl()
  const term = useContext(DirectorySearch)?.trim().toLowerCase()
  const label = intl.formatMessage(titles[area])
  const id = useId()
  const [expanded, setExpanded] = useState(
    () =>
      term === area ||
      term === label.toLowerCase() ||
      (initiallyOpen ?? (area === 'feedback' || area === 'users' || area === 'destination'))
  )
  return (
    <section
      data-integration-area={area}
      className="min-w-0 rounded-panel border border-border bg-card"
    >
      <h2>
        <button
          type="button"
          aria-expanded={expanded}
          aria-controls={id}
          aria-label={label}
          className="flex w-full items-center gap-3 rounded-panel px-4 py-3.5 text-start hover:bg-muted/40 focus-visible:outline-2 focus-visible:outline-ring sm:px-5"
          onClick={() => setExpanded(!expanded)}
        >
          <span className="shrink-0 text-sm font-semibold">{label}</span>
          {!expanded && (
            <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground" title={summary}>
              {summary}
            </span>
          )}
          {expanded ? (
            <ChevronDownIcon
              aria-hidden="true"
              className="ms-auto size-4 shrink-0 text-muted-foreground"
            />
          ) : (
            <ChevronRightIcon
              aria-hidden="true"
              className="ms-auto size-4 shrink-0 text-muted-foreground rtl:-scale-x-100"
            />
          )}
        </button>
      </h2>
      <div id={id} hidden={!expanded} className="space-y-4 border-t border-border/60 p-4 sm:p-5">
        {children}
      </div>
    </section>
  )
}

// The provider owns its pause switch. The page owns the credential dialog,
// documentation and disconnect action. Keep those controls in one place.
export const FooterContext = createContext<{
  about: ReactNode
  actions: ReactNode
  summary: string
  name: string
} | null>(null)

export function IntegrationFooter({ children }: { children?: ReactNode }) {
  const footer = useContext(FooterContext)
  if (!footer) return <>{children}</>
  return (
    <>
      <IntegrationSection area="about" summary={footer.name}>
        {footer.about}
      </IntegrationSection>
      <IntegrationSection area="connection" summary={footer.summary}>
        {children}
        <div className="flex flex-wrap items-center gap-3">{footer.actions}</div>
      </IntegrationSection>
    </>
  )
}
