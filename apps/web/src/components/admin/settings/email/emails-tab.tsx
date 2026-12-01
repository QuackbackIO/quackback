/**
 * Settings > Email, Emails tab: every email the workspace sends, grouped by
 * module, with a switch for each one a workspace can turn off. Off means no
 * email for anyone in the workspace; in-app notices carry on.
 */
import { Suspense, lazy, useId, useState, useSyncExternalStore, type ReactNode } from 'react'
import { useIntl, type MessageDescriptor } from 'react-intl'
import type { EmailPurposeId } from '@quackback/email/purposes'
import { useSuspenseQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { ChevronDownIcon, MagnifyingGlassIcon, SparklesIcon } from '@heroicons/react/24/solid'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { emailSwitchQueries } from '@/lib/client/queries/email-switches'
import {
  useFeatureFlags,
  usePermissions,
  useWorkspaceSettings,
} from '@/lib/client/hooks/use-root-context'
import { emailGroupAnchor } from '@/components/admin/settings/settings-card'
import { canOpenSettingsPage } from '@/lib/shared/settings-page-access'
import { pickedColour } from '@/lib/shared/theme/base'
import type { BrandingConfig } from '@/lib/server/domains/settings/settings.types'
import { cn } from '@/lib/shared/utils'
import { EmailRowControl, rowSubline } from './email-row-control'
import {
  SECURITY_EMAILS,
  SENT_TO_NAMES,
  SHARED_WORDS,
  buildEmailGroups,
  rowNeedsConfirm,
  securityEmailName,
  securityMatches,
  securitySummary,
  securityTitle,
  type EmailGroupView,
  type EmailRowDef,
  type EmailRowView,
} from './email-rows'
import { useEmailSwitch } from './use-email-switch'

const TurnOffDialog = lazy(() =>
  import('./turn-off-dialog').then((module) => ({ default: module.TurnOffDialog }))
)
const EmailSheet = lazy(() =>
  import('./email-sheet').then((module) => ({ default: module.EmailSheet }))
)

const messages = {
  brand: { id: 'admin.settings.workspace.email.tab.brand', defaultMessage: 'Brand' },
  branded: {
    id: 'admin.settings.workspace.email.tab.branded',
    defaultMessage: 'Every email uses your workspace brand',
  },
  unbranded: {
    id: 'admin.settings.workspace.email.tab.unbranded',
    defaultMessage: 'Emails use the standard look until you set your brand.',
  },
  editInPortal: {
    id: 'admin.settings.workspace.email.tab.editInPortal',
    defaultMessage: 'Edit in Portal',
  },
  previewEmail: {
    id: 'admin.settings.workspace.email.tab.previewEmail',
    defaultMessage: 'Preview an email',
  },
  setBrand: { id: 'admin.settings.workspace.email.tab.setBrand', defaultMessage: 'Set your brand' },
  mainColour: {
    id: 'admin.settings.workspace.email.tab.mainColour',
    defaultMessage: 'Main colour {colour}',
  },
  search: {
    id: 'admin.settings.workspace.email.tab.searchEmails',
    defaultMessage: 'Search emails',
  },
  sentTo: { id: 'admin.settings.workspace.email.tab.sentTo', defaultMessage: 'Sent to' },
  accountHolders: {
    id: 'admin.settings.workspace.email.tab.accountHolders',
    defaultMessage: 'Account holders',
  },
  noMatch: {
    id: 'admin.settings.workspace.email.tab.noMatch',
    defaultMessage: 'No emails match "{query}"',
  },
  foundNone: {
    id: 'admin.settings.workspace.email.tab.foundNone',
    defaultMessage: 'No emails match',
  },
  found: {
    id: 'admin.settings.workspace.email.tab.found',
    defaultMessage: '{count, plural, one {# email} other {# emails}}',
  },
} satisfies Record<string, MessageDescriptor>

/** A row waiting on the confirm, with the copies turning it off would stop. */
interface Confirming {
  row: EmailRowDef
  stopping: readonly EmailPurposeId[]
}

/**
 * The grid every row and heading shares: name | Sent to | control | chevron.
 * The columns are set once on the list (LIST_COLUMNS) and read by each row,
 * which keeps every row's markup short.
 */
const LIST_COLUMNS =
  '[--email-cols:minmax(0,1fr)_auto_1rem] sm:[--email-cols:minmax(0,1fr)_10rem_14rem_1rem]'

/**
 * The workspace's main colour, as picked in Portal > Customise: the dark side
 * for a dark-only portal, else light, else the other side. Null when none is
 * picked, which is when emails keep the standard look.
 */
export function brandMainColour(config: BrandingConfig | null | undefined): string | null {
  if (!config) return null
  const sides =
    config.themeMode === 'dark' ? [config.dark, config.light] : [config.light, config.dark]
  for (const side of sides) {
    const colour = side ? pickedColour(side as Record<string, string>, 'primary') : undefined
    if (colour) return colour
  }
  return null
}

const noSubscribe = () => () => {}

/** The email "Preview an email" opens: one customers get, New comment when shown. */
export const PREVIEW_ROW_KEY = 'new-comment'

function BrandStrip({ canEditBrand, onPreview }: { canEditBrand: boolean; onPreview: () => void }) {
  const intl = useIntl()
  const settings = useWorkspaceSettings()
  const colour = brandMainColour(settings?.brandingConfig)
  const logoUrl = settings?.brandingData?.logoUrl ?? null
  const name = settings?.brandingData?.name || settings?.name || ''
  // Drawn once the page is live, not in the server's HTML: the preview needs
  // the page's code anyway, and this page's HTML is kept lean.
  const live = useSyncExternalStore(
    noSubscribe,
    () => true,
    () => false
  )
  const previewButton = live ? (
    <Button variant="outline" size="sm" onClick={onPreview}>
      {intl.formatMessage(messages.previewEmail)}
    </Button>
  ) : null
  const portalLink = (children: ReactNode, variant: 'outline' | 'default') =>
    canEditBrand ? (
      <Button variant={variant} size="sm" asChild>
        <Link to="/admin/settings/portal/customise">{children}</Link>
      </Button>
    ) : null

  if (!colour) {
    return (
      <div
        data-testid="email-brand-strip"
        className="flex flex-wrap items-center gap-3.5 rounded-xl border border-dashed border-border p-3.5"
      >
        <span className="flex size-9 items-center justify-center rounded-lg bg-muted">
          <SparklesIcon className="size-4 text-muted-foreground" aria-hidden />
        </span>
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="text-sm font-semibold">{intl.formatMessage(messages.brand)}</span>
          <span className="text-[13px] text-muted-foreground">
            {intl.formatMessage(messages.unbranded)}
          </span>
        </div>
        {previewButton}
        {portalLink(intl.formatMessage(messages.setBrand), 'default')}
      </div>
    )
  }

  return (
    <div
      data-testid="email-brand-strip"
      className="flex flex-wrap items-center gap-3.5 rounded-xl border border-border px-3.5 py-3"
    >
      {logoUrl ? (
        <img src={logoUrl} alt={name} className="size-9 rounded-lg object-cover" />
      ) : (
        <span className="text-sm font-semibold">{name}</span>
      )}
      <span
        role="img"
        aria-label={intl.formatMessage(messages.mainColour, { colour })}
        className="h-[22px] w-10 rounded-md border border-border/60"
        style={{ background: colour }}
      />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="text-sm font-semibold">{intl.formatMessage(messages.brand)}</span>
        <span className="text-[13px] text-muted-foreground">
          {intl.formatMessage(messages.branded)}
        </span>
      </div>
      {previewButton}
      {portalLink(<>{intl.formatMessage(messages.editInPortal)} ›</>, 'outline')}
    </div>
  )
}

interface RowProps {
  onOpen: () => void
  onToggle: (on: boolean) => void
  pending: boolean
  canOpenWorkflows: boolean
}

function EmailRow({
  row,
  onOpen,
  onToggle,
  pending,
  canOpenWorkflows,
}: RowProps & { row: EmailRowView }) {
  const intl = useIntl()
  const subline = rowSubline(intl, row)
  const sublineId = useId()
  const off = row.mode === 'switch' && !row.on
  return (
    <div className="email-row email-item">
      <span className="flex min-w-0 flex-col">
        {/* The name opens the email's sheet; the button covers the row. */}
        <button
          type="button"
          onClick={onOpen}
          className={cn('email-row-name', off && 'text-muted-foreground')}
        >
          {intl.formatMessage(row.name)}
        </button>
        {subline && (
          <span id={sublineId} className="email-sub">
            {subline}
          </span>
        )}
      </span>
      <span className="hidden sm:block">{intl.formatMessage(SENT_TO_NAMES[row.sentTo])}</span>
      <EmailRowControl
        row={row}
        onToggle={onToggle}
        pending={pending}
        describedBy={row.onlyTo ? sublineId : undefined}
        canOpenWorkflows={canOpenWorkflows}
      />
      <span aria-hidden className="email-chevron">
        ›
      </span>
    </div>
  )
}

function GroupSection({
  group,
  rowProps,
}: {
  group: EmailGroupView
  rowProps: (row: EmailRowView) => RowProps
}) {
  const intl = useIntl()
  const headingId = `email-group-${group.key}`
  return (
    <section
      id={emailGroupAnchor(group.key)}
      aria-labelledby={headingId}
      className="flex scroll-mt-4 flex-col"
    >
      <div className="email-row sticky top-0 z-20 bg-background pb-2">
        <h2 id={headingId} className="text-sm font-semibold">
          {intl.formatMessage(group.name)}
        </h2>
        <span className="hidden text-xs text-muted-foreground sm:block">
          {intl.formatMessage(messages.sentTo)}
        </span>
      </div>
      <div className="overflow-hidden rounded-xl border border-border">
        {group.rows.map((row) => (
          <EmailRow key={row.key} row={row} {...rowProps(row)} />
        ))}
        {group.ticketRows.length > 0 && (
          <>
            <h3
              className={cn(
                'bg-muted/40 px-4 pt-2 pb-1.5 text-xs font-semibold text-muted-foreground',
                group.rows.length > 0 && 'border-t border-border/50'
              )}
            >
              {intl.formatMessage(SHARED_WORDS.tickets)}
            </h3>
            {group.ticketRows.map((row) => (
              <EmailRow key={row.key} row={row} {...rowProps(row)} />
            ))}
          </>
        )}
      </div>
    </section>
  )
}

function SecuritySection({ query }: { query: string }) {
  const intl = useIntl()
  const [open, setOpen] = useState(false)
  const shown = securityMatches(intl, query)
  const always = intl.formatMessage(SHARED_WORDS.always)
  const accountHolders = intl.formatMessage(messages.accountHolders)
  if (shown.length === 0) return null
  // A search that matches one of its emails by name shows it.
  const expanded = open || (query.trim() !== '' && shown.length < SECURITY_EMAILS.length)
  return (
    <section className="flex flex-col pt-1.5">
      <div className="overflow-hidden rounded-xl border border-border">
        <button
          type="button"
          aria-expanded={expanded}
          aria-controls="email-security-list"
          onClick={() => setOpen((v) => !v)}
          className="email-row email-item w-full py-3.5 text-start focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
        >
          <span className="flex min-w-0 flex-col gap-0.5">
            <span className="text-sm font-semibold">{securityTitle(intl)}</span>
            <span className="text-[13px] text-muted-foreground">
              {securitySummary(intl, SECURITY_EMAILS.length)}
            </span>
          </span>
          <span className="hidden sm:block">{accountHolders}</span>
          <span className="text-end text-muted-foreground">{always}</span>
          <ChevronDownIcon
            className={cn('size-4 text-muted-foreground', expanded && 'rotate-180')}
            aria-hidden
          />
        </button>
        {expanded && (
          <ul id="email-security-list" className="border-t border-border/50">
            {shown.map((email) => (
              <li key={email.id} className="email-row">
                <span className="text-sm">{securityEmailName(intl, email)}</span>
                <span className="hidden sm:block">{accountHolders}</span>
                <span className="text-end text-muted-foreground">{always}</span>
                <span />
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  )
}

export function EmailsTab() {
  const intl = useIntl()
  const { data: switches } = useSuspenseQuery(emailSwitchQueries.list())
  const flags = useFeatureFlags()
  const permissions = usePermissions()
  const { toggle, pending } = useEmailSwitch()
  const [query, setQuery] = useState('')
  const [confirming, setConfirming] = useState<Confirming | null>(null)
  const [openKey, setOpenKey] = useState<string | null>(null)
  // Each overlay's code loads the first time it is needed, then stays.
  const [dialogLoaded, setDialogLoaded] = useState(false)
  const [sheetLoaded, setSheetLoaded] = useState(false)

  const groups = buildEmailGroups({ intl, switches, flags, query })
  const canOpenWorkflows = canOpenSettingsPage(permissions, '/admin/settings/workflows')
  const canEditBrand = canOpenSettingsPage(permissions, '/admin/settings/portal/customise')

  // Turning on never asks. Turning off asks when the copies it stops (those
  // still on) reach anyone outside the team.
  const requestToggle = (row: EmailRowView, on: boolean) => {
    if (!on && rowNeedsConfirm(row, row.onPurposes)) {
      setDialogLoaded(true)
      setConfirming({ row, stopping: row.onPurposes })
      return
    }
    void toggle(row, on)
  }
  const openSheet = (key: string) => {
    setSheetLoaded(true)
    setOpenKey(key)
  }
  const rowProps = (row: EmailRowView): RowProps => ({
    onOpen: () => openSheet(row.key),
    onToggle: (on: boolean) => requestToggle(row, on),
    pending: pending.has(row.key),
    canOpenWorkflows,
  })
  const securityFound = securityMatches(intl, query)
  const securityShown = securityFound.length > 0
  const searching = query.trim() !== ''
  const found =
    groups.reduce((n, g) => n + g.rows.length + g.ticketRows.length, 0) + securityFound.length

  return (
    <div className={cn('flex flex-col gap-4', LIST_COLUMNS)}>
      <BrandStrip canEditBrand={canEditBrand} onPreview={() => openSheet(PREVIEW_ROW_KEY)} />

      <div className="relative w-full sm:w-72">
        <MagnifyingGlassIcon
          className="pointer-events-none absolute top-1/2 start-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
          aria-hidden
        />
        <Input
          type="search"
          aria-label={intl.formatMessage(messages.search)}
          placeholder={intl.formatMessage(messages.search)}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          className="ps-8"
        />
      </div>

      {groups.map((group) => (
        <GroupSection key={group.key} group={group} rowProps={rowProps} />
      ))}

      <SecuritySection query={query} />

      {groups.length === 0 && !securityShown && (
        <p className="py-6 text-center text-sm text-muted-foreground">
          {intl.formatMessage(messages.noMatch, { query: query.trim() })}
        </p>
      )}
      <p role="status" aria-live="polite" className="sr-only">
        {!searching
          ? ''
          : found === 0
            ? intl.formatMessage(messages.foundNone)
            : intl.formatMessage(messages.found, { count: found })}
      </p>

      {dialogLoaded && (
        <Suspense fallback={null}>
          <TurnOffDialog
            confirming={confirming}
            onClose={() => setConfirming(null)}
            onConfirm={(row) => {
              setConfirming(null)
              void toggle(row, false)
            }}
          />
        </Suspense>
      )}
      {sheetLoaded && (
        <Suspense fallback={null}>
          <EmailSheet
            rowKey={openKey}
            onClose={() => setOpenKey(null)}
            onToggle={requestToggle}
            pending={pending}
            canOpenWorkflows={canOpenWorkflows}
          />
        </Suspense>
      )}
    </div>
  )
}
