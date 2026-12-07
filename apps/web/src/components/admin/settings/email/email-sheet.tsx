/**
 * One email of the Emails tab on its own ("Only this email"): who gets it,
 * when, its switch, the address it is sent from with a way to the Sender
 * tab, and a preview of it with "Send test to me". Loaded only when a row is
 * first opened; the sender is read and the preview rendered on open.
 */
import { Suspense, lazy, useId, type ReactNode } from 'react'
import { useIntl, type IntlShape, type MessageDescriptor } from 'react-intl'
import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { namedAddress } from '@quackback/email/named-address'
import { Badge } from '@/components/ui/badge'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet'
import { emailChannelConfigQuery, surfaceSenderQuery } from '@/lib/client/queries/channel-accounts'
import { emailSwitchQueries } from '@/lib/client/queries/email-switches'
import { usePermissions } from '@/lib/client/hooks/use-root-context'
import {
  EMAIL_SENDING_PERMISSION,
  SUPPORT_SENDER_PERMISSIONS,
  SURFACE_SENDER_READ_PERMISSIONS,
} from '@/lib/shared/email-sending-permissions'
import type { EmailChannelConfigDTO } from '@/lib/server/functions/channel-accounts'
import { EmailRowControl, rowSubline } from './email-row-control'
import {
  GROUP_NAMES,
  SENT_TO_NAMES,
  SHARED_WORDS,
  emailRowView,
  findRow,
  rowSenderSurface,
  type EmailRowDef,
  type EmailRowView,
} from './email-rows'

const EmailPreview = lazy(() =>
  import('./email-preview').then((module) => ({ default: module.EmailPreview }))
)

const messages = {
  onlyThis: {
    id: 'admin.settings.workspace.email.sheet.onlyThis',
    defaultMessage: 'Only this email',
  },
  sentFrom: {
    id: 'admin.settings.workspace.email.sheet.sentFrom',
    defaultMessage: 'Sent from <from>{address}</from>',
  },
  change: { id: 'admin.settings.workspace.email.sheet.change', defaultMessage: 'Change' },
  inbox: {
    id: 'admin.settings.workspace.email.sheet.inbox',
    defaultMessage: 'the address the customer wrote to',
  },
} satisfies Record<string, MessageDescriptor>

/** Who support email is sent from, as the Send from card would show it. */
export function supportSender(
  intl: IntlShape,
  config: EmailChannelConfigDTO | undefined
): string | null {
  if (!config) return null
  const choice = config.senders.support ?? config.senders.default
  if (choice?.mode === 'inbox') return intl.formatMessage(messages.inbox)
  const address =
    choice?.mode === 'address' ? config.sendingAddresses.find((a) => a.id === choice.id) : null
  if (address?.address)
    return namedAddress(address.senderName ?? config.workspaceName, address.address)
  return config.defaultFrom
}

function useSentFrom(row: EmailRowDef): string | null {
  const intl = useIntl()
  const permissions = usePermissions()
  const surface = rowSenderSurface(row)
  const holdsAny = (list: readonly string[]) => list.some((p) => permissions.has(p as never))
  const product = surface === 'support' ? null : surface
  const productSender = useQuery({
    ...surfaceSenderQuery(product ?? 'feedback'),
    enabled: product !== null && holdsAny(SURFACE_SENDER_READ_PERMISSIONS[product]),
  })
  const support = useQuery({
    ...emailChannelConfigQuery(),
    enabled: product === null && holdsAny(SUPPORT_SENDER_PERMISSIONS),
  })
  return product ? (productSender.data?.from ?? null) : supportSender(intl, support.data)
}

function SheetBody({
  row,
  onToggle,
  pending,
  canOpenWorkflows,
}: {
  row: EmailRowDef
  onToggle: (row: EmailRowView, on: boolean) => void
  pending: ReadonlySet<string>
  canOpenWorkflows: boolean
}) {
  const intl = useIntl()
  const sublineId = useId()
  const { data: switches = [] } = useQuery(emailSwitchQueries.list())
  const view = emailRowView(row, switches)
  const from = useSentFrom(row)
  const canChangeSender = usePermissions().has(EMAIL_SENDING_PERMISSION)
  const name = intl.formatMessage(row.name)
  const group = intl.formatMessage(GROUP_NAMES[row.group])
  const where = row.tickets ? `${group} › ${intl.formatMessage(SHARED_WORDS.tickets)}` : group
  const subline = rowSubline(intl, view)
  return (
    <>
      <SheetHeader className="gap-2 border-b border-border/60 pe-12">
        <div className="flex flex-wrap items-center gap-2">
          <SheetTitle className="text-lg">{name}</SheetTitle>
          <Badge variant="outline">{intl.formatMessage(SENT_TO_NAMES[view.sentTo])}</Badge>
          <Badge variant="secondary">{intl.formatMessage(messages.onlyThis)}</Badge>
        </div>
        <SheetDescription>
          {subline ? <span id={sublineId}>{subline}. </span> : null}
          {where}
        </SheetDescription>
      </SheetHeader>
      <div className="flex items-center justify-between gap-4 px-4">
        <span className="text-sm font-medium">{name}</span>
        <EmailRowControl
          row={view}
          onToggle={(on) => onToggle(view, on)}
          pending={pending.has(row.key)}
          describedBy={view.onlyTo ? sublineId : undefined}
          canOpenWorkflows={canOpenWorkflows}
        />
      </div>
      {from && (
        <p className="border-t border-border/60 px-4 pt-4 text-sm text-muted-foreground">
          {intl.formatMessage(messages.sentFrom, {
            address: from,
            from: (chunks: ReactNode[]) => <span className="text-foreground">{chunks}</span>,
          })}
          {canChangeSender && (
            <>
              {' · '}
              <Link
                to="/admin/settings/email"
                search={{ tab: 'sender' }}
                hash="send-from"
                className="underline-offset-4 hover:text-foreground hover:underline"
              >
                {intl.formatMessage(messages.change)}
              </Link>
            </>
          )}
        </p>
      )}
      <div className="border-t border-border/60 px-4 pt-4 pb-6">
        <Suspense fallback={null}>
          <EmailPreview key={row.key} name={name} purposes={row.purposes} />
        </Suspense>
      </div>
    </>
  )
}

export function EmailSheet({
  rowKey,
  onClose,
  onToggle,
  pending,
  canOpenWorkflows,
}: {
  /** The open row's key; null when closed. */
  rowKey: string | null
  onClose: () => void
  onToggle: (row: EmailRowView, on: boolean) => void
  pending: ReadonlySet<string>
  canOpenWorkflows: boolean
}) {
  const row = rowKey ? findRow(rowKey) : undefined
  return (
    <Sheet open={!!row} onOpenChange={(open) => !open && onClose()}>
      <SheetContent side="right" className="w-full overflow-y-auto sm:max-w-2xl">
        {row && (
          <SheetBody
            row={row}
            onToggle={onToggle}
            pending={pending}
            canOpenWorkflows={canOpenWorkflows}
          />
        )}
      </SheetContent>
    </Sheet>
  )
}
