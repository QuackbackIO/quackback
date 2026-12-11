/**
 * Settings > Email, Emails tab: every email the workspace sends, grouped by
 * module, with a switch for each one a workspace can turn off and a preview of
 * each. Off means no email for anyone in the workspace; in-app notices carry
 * on. Emails nobody can turn off are in one closed row at the end.
 */
import { Suspense, lazy, useId, useState, type ReactNode } from 'react'
import { useIntl, type MessageDescriptor } from 'react-intl'
import type { EmailPurposeId } from '@quackback/email/purposes'
import { useSuspenseQuery } from '@tanstack/react-query'
import { ChevronDownIcon } from '@heroicons/react/24/solid'
import { emailSwitchQueries } from '@/lib/client/queries/email-switches'
import { useFeatureFlags, usePermissions } from '@/lib/client/hooks/use-root-context'
import { emailGroupAnchor } from '@/components/admin/settings/settings-card'
import { canOpenSettingsPage } from '@/lib/shared/settings-page-access'
import { cn } from '@/lib/shared/utils'
import { EmailRowControl, rowSublines } from './email-row-control'
import {
  SHARED_WORDS,
  alwaysSentRows,
  buildEmailGroups,
  rowAudience,
  rowNeedsConfirm,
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
  preview: { id: 'admin.settings.workspace.email.preview.title', defaultMessage: 'Preview' },
  previewOf: {
    id: 'admin.settings.workspace.email.preview.frameTitle',
    defaultMessage: 'Preview of {name}',
  },
  alwaysSummary: {
    id: 'admin.settings.workspace.email.security.summary',
    defaultMessage:
      '{count, plural, one {# email, such as sign-in links and password resets} other {# emails, such as sign-in links and password resets}}',
  },
} satisfies Record<string, MessageDescriptor>

/** A row waiting on the confirm, with the copies turning it off would stop. */
interface Confirming {
  row: EmailRowDef
  stopping: readonly EmailPurposeId[]
}

/** The columns every row shares: name | Preview | control. Each row reads them from the list. */
const LIST_COLUMNS = '[--email-cols:minmax(0,1fr)_auto_auto]'

interface RowProps {
  onOpen: () => void
  onToggle: (on: boolean) => void
  pending: boolean
  canOpenWorkflows: boolean
}

/** One email: its name, who gets it, and a Preview button. */
function EmailRowShell({
  row,
  sublines = [],
  sublineId,
  off = false,
  onOpen,
  control,
}: {
  row: EmailRowDef
  sublines?: MessageDescriptor[]
  sublineId?: string
  off?: boolean
  onOpen: () => void
  control?: ReactNode
}) {
  const intl = useIntl()
  const name = intl.formatMessage(row.name)
  return (
    <div className="email-row">
      <div className="min-w-0">
        <p className="flex flex-wrap items-baseline gap-x-2 text-muted-foreground">
          <span className={cn('text-sm font-medium', !off && 'text-foreground')}>{name}</span>
          <span>{intl.formatMessage(rowAudience(row))}</span>
        </p>
        {sublines.length > 0 && (
          <div id={sublineId} className="email-sub">
            {sublines.map((line) => (
              <p key={line.id}>{intl.formatMessage(line)}</p>
            ))}
          </div>
        )}
      </div>
      <button
        type="button"
        onClick={onOpen}
        aria-label={intl.formatMessage(messages.previewOf, { name })}
        className={cn('email-row-preview', !control && 'col-span-2 justify-self-end')}
      >
        {intl.formatMessage(messages.preview)}
      </button>
      {control}
    </div>
  )
}

function EmailRow({
  row,
  onOpen,
  onToggle,
  pending,
  canOpenWorkflows,
}: RowProps & { row: EmailRowView }) {
  const sublines = rowSublines(row)
  const sublineId = useId()
  return (
    <EmailRowShell
      row={row}
      sublines={sublines}
      sublineId={sublineId}
      off={row.mode === 'switch' && !row.on}
      onOpen={onOpen}
      control={
        <EmailRowControl
          row={row}
          onToggle={onToggle}
          pending={pending}
          describedBy={sublines.length > 0 ? sublineId : undefined}
          canOpenWorkflows={canOpenWorkflows}
        />
      }
    />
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
      <h2
        id={headingId}
        className="sticky top-0 z-20 bg-background px-4 pt-2.5 pb-2 text-sm font-semibold"
      >
        {intl.formatMessage(group.name)}
      </h2>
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

function AlwaysSentSection({
  rows,
  onOpen,
}: {
  rows: readonly EmailRowDef[]
  onOpen: (key: string) => void
}) {
  const intl = useIntl()
  const [open, setOpen] = useState(false)
  return (
    <section className="pt-1.5">
      <div className="overflow-hidden rounded-xl border border-border">
        <button
          type="button"
          aria-expanded={open}
          aria-controls={open ? 'email-always-list' : undefined}
          onClick={() => setOpen((v) => !v)}
          className="flex w-full items-center justify-between gap-3 px-4 py-3.5 text-start hover:bg-muted/40 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset"
        >
          <span className="flex min-w-0 flex-col gap-0.5">
            <span className="text-sm font-semibold">{intl.formatMessage(SHARED_WORDS.always)}</span>
            <span className="text-[13px] text-muted-foreground">
              {intl.formatMessage(messages.alwaysSummary, { count: rows.length })}
            </span>
          </span>
          <ChevronDownIcon
            className={cn('size-4 shrink-0 text-muted-foreground', open && 'rotate-180')}
            aria-hidden
          />
        </button>
        {open && (
          <div id="email-always-list" className="border-t border-border/50">
            {rows.map((row) => (
              <EmailRowShell key={row.key} row={row} onOpen={() => onOpen(row.key)} />
            ))}
          </div>
        )}
      </div>
    </section>
  )
}

export function EmailsTab() {
  const { data: switches } = useSuspenseQuery(emailSwitchQueries.list())
  const flags = useFeatureFlags()
  const permissions = usePermissions()
  const { toggle, pending } = useEmailSwitch()
  const [confirming, setConfirming] = useState<Confirming | null>(null)
  const [openKey, setOpenKey] = useState<string | null>(null)
  // Each overlay's code loads the first time it is needed, then stays.
  const [dialogLoaded, setDialogLoaded] = useState(false)
  const [sheetLoaded, setSheetLoaded] = useState(false)

  const groups = buildEmailGroups({ switches, flags })
  const always = alwaysSentRows(flags)
  const canOpenWorkflows = canOpenSettingsPage(permissions, '/admin/settings/workflows')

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

  return (
    <div className={cn('flex flex-col gap-4', LIST_COLUMNS)}>
      {groups.map((group) => (
        <GroupSection key={group.key} group={group} rowProps={rowProps} />
      ))}

      <AlwaysSentSection rows={always} onOpen={openSheet} />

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
            // In the order the tab lists them: the sheet steps through them.
            rows={[...groups.flatMap((g) => [...g.rows, ...g.ticketRows]), ...always]}
            openKey={openKey}
            onOpen={setOpenKey}
          />
        </Suspense>
      )}
    </div>
  )
}
