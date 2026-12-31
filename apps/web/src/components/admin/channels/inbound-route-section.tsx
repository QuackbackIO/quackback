import { useRef, useState, type FormEvent } from 'react'
import { FormattedMessage, useIntl } from 'react-intl'
import { Link } from '@tanstack/react-router'
import {
  ClipboardDocumentIcon,
  EllipsisHorizontalIcon,
  PlusIcon,
} from '@heroicons/react/24/outline'
import { toast } from 'sonner'
import { z } from 'zod'
import { SettingsCard } from '@/components/admin/settings/settings-card'
import { ConfirmDialog } from '@/components/shared/confirm-dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import {
  useCreateInboundRoute,
  useUpdateInboundTrust,
  useClearInboundForwarding,
} from '@/lib/client/mutations/channel-accounts'
import type {
  EmailChannelConfigDTO,
  ForwardingAddressDTO,
} from '@/lib/server/functions/channel-accounts'
import { cn } from '@/lib/shared/utils'
import { inboundTarget } from './email-config-view'
import { sendingErrorText } from './sending-error-text'
import { routingMessages as R } from './routing-messages'

const TRUST_OPTIONS = [
  {
    value: 'strict',
    label: {
      id: 'admin.settings.domains.sending.emailChannelSettings.trustStrict',
      defaultMessage: 'Quarantine',
    },
  },
  {
    value: 'lenient',
    label: {
      id: 'admin.settings.domains.sending.emailChannelSettings.trustLenient',
      defaultMessage: 'Accept',
    },
  },
] as const

const EDIT = {
  id: 'admin.settings.domains.sending.emailChannelSettings.edit',
  defaultMessage: 'Edit',
}
const REMOVE = {
  id: 'admin.settings.domains.sending.emailChannelSettings.remove',
  defaultMessage: 'Remove',
}
const SAVE = {
  id: 'admin.settings.domains.sending.emailChannelSettings.save',
  defaultMessage: 'Save',
}
const CANCEL = {
  id: 'admin.settings.domains.sending.emailChannelSettings.cancel',
  defaultMessage: 'Cancel',
}

function ForwardingDestination({ address }: { address: string }) {
  const intl = useIntl()
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(address)
      toast.success(intl.formatMessage(R.eCopied))
    } catch {
      toast.error(intl.formatMessage(R.eErrorCopy))
    }
  }
  return (
    <div className="mb-4 flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px]">
      <span className="text-muted-foreground">{intl.formatMessage(R.eForward)}</span>
      <div className="inline-flex min-w-0 max-w-full items-center gap-1">
        <span dir="ltr" className="min-w-0 select-all font-medium [overflow-wrap:anywhere]">
          {address}
        </span>
        <Button
          type="button"
          size="icon-sm"
          variant="ghost"
          className="shrink-0 text-muted-foreground"
          aria-label={intl.formatMessage(R.eCopy)}
          title={intl.formatMessage(R.eCopy)}
          onClick={copy}
        >
          <ClipboardDocumentIcon className="size-4" />
        </Button>
      </div>
    </div>
  )
}

function workflowStatus(status: ForwardingAddressDTO['workflows'][number]['status']) {
  return status === 'live' ? R.eLive : status === 'paused' ? R.ePaused : R.eDraft
}

function AddressLinks({ row }: { row: ForwardingAddressDTO }) {
  const intl = useIntl()
  return row.workflows.map(({ id, name, status }) => (
    <Link
      key={id}
      to="/admin/settings/workflows/$workflowId"
      params={{ workflowId: id }}
      className="block w-fit text-xs text-muted-foreground underline decoration-border underline-offset-2 hover:text-foreground hover:decoration-current [overflow-wrap:anywhere]"
    >
      {intl.formatMessage(R.eRule, { workflow: <bdi dir="auto">{name}</bdi> })} ·{' '}
      {intl.formatMessage(workflowStatus(status))}
    </Link>
  ))
}

function AddressActions({
  row,
  menu,
  disabled,
  edit,
  remove,
}: {
  row: ForwardingAddressDTO
  menu: boolean
  disabled: boolean
  edit: () => void
  remove: () => void
}) {
  const intl = useIntl()
  if (!menu)
    return (
      <div className="flex shrink-0 items-center gap-1.5">
        <Button size="sm" variant="outline" onClick={edit} disabled={disabled}>
          {intl.formatMessage(EDIT)}
        </Button>
        <Button size="sm" variant="ghost" onClick={remove} disabled={disabled}>
          {intl.formatMessage(REMOVE)}
        </Button>
      </div>
    )
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          size="icon-sm"
          variant="ghost"
          disabled={disabled}
          aria-label={intl.formatMessage(R.eManage, { address: row.address })}
        >
          <EllipsisHorizontalIcon className="size-4" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem onClick={edit}>{intl.formatMessage(EDIT)}</DropdownMenuItem>
        <DropdownMenuItem onClick={remove} variant="destructive">
          {intl.formatMessage(REMOVE)}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

export function InboundRouteSection({
  config,
  failed,
}: {
  config?: EmailChannelConfigDTO
  failed: boolean
}) {
  const intl = useIntl()
  const t = intl.formatMessage
  const [value, setValue] = useState('')
  // Undefined closes the form. Null adds an address. A string identifies
  // the exact row being edited even when another admin changes the order.
  const [editing, setEditing] = useState<string | null>()
  const [removing, setRemoving] = useState<ForwardingAddressDTO>()
  const [actionError, setActionError] = useState<string | null>(null)
  const input = useRef<HTMLInputElement>(null)
  const create = useCreateInboundRoute()
  const clear = useClearInboundForwarding()
  const trust = useUpdateInboundTrust()
  const showError = (fallback: string) => (error: unknown) =>
    setActionError(sendingErrorText(intl, error, fallback))
  const platformAddress = config?.platformAddress
  const inboundTrust = config?.inboundRoute?.inboundTrust ?? 'strict'
  const legacy = inboundTarget(config?.inboundRoute)
  const rows: ForwardingAddressDTO[] =
    config?.forwardingAddresses ??
    (legacy
      ? [
          {
            address: legacy,
            byAddress: false,
            permitted: !!config?.forwardingTargetPermitted,
            replyFrom: null,
            workflows: [],
          },
        ]
      : [])
  const current = rows.find((row) => row.address === editing)
  const showEditor = editing !== undefined || !rows.length
  const pending = create.isPending || clear.isPending || trust.isPending
  const linkedWarning = (row: ForwardingAddressDTO) => {
    if (!row.workflows.length) return ''
    const names = intl.formatList(
      row.workflows.map(({ name, status }) => `\u2068${name}\u2069 (${t(workflowStatus(status))})`)
    )
    return [t(R.eRule, { workflow: names }), t(R.eLinkedHint)].join('. ')
  }
  const draft = value.trim().toLowerCase()
  const reset = () => {
    setValue('')
    setEditing(undefined)
    setActionError(null)
  }
  const open = (address: string | null) => {
    setValue(address ?? '')
    setEditing(address)
    setActionError(null)
    requestAnimationFrame(() => input.current?.focus())
  }
  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (pending || !draft || draft === editing) return
    if (draft.length > 254 || !z.email().safeParse(draft).success)
      return setActionError(t(R.eValid))
    if (draft === platformAddress?.toLowerCase()) return setActionError(t(R.ePlatform))
    if (rows.some((row) => row.address === draft)) return setActionError(t(R.eDuplicate))
    setActionError(null)
    create.mutate(
      { forwardingTarget: draft, previous: editing ?? null },
      {
        onSuccess: () => {
          reset()
          const firstInbox = !config?.inboundRoute && !config?.senders.support
          toast.success(t(R.eSaved), {
            description:
              [
                platformAddress && t(R.eConnected, { address: platformAddress }),
                firstInbox && t(R.eInbox),
              ]
                .filter(Boolean)
                .join(' ') || undefined,
          })
        },
        onError: showError(
          t({
            id: 'admin.settings.domains.sending.emailChannelSettings.saveForwardingFailed',
            defaultMessage: "Couldn't save the forwarding address.",
          })
        ),
      }
    )
  }
  const editor = (
    <form noValidate onSubmit={save} className="space-y-1.5">
      <Label htmlFor="fwd">
        <FormattedMessage
          id="admin.settings.domains.sending.emailChannelSettings.forwardingAddress"
          defaultMessage="Forwarding address"
        />
      </Label>
      <div className="flex flex-wrap items-center gap-2">
        <Input
          ref={input}
          id="fwd"
          dir="ltr"
          type="email"
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          maxLength={254}
          className="min-w-0 flex-[1_1_14rem]"
          value={value}
          onChange={(e) => {
            setValue(e.target.value)
            setActionError(null)
          }}
          onKeyDown={(event) => {
            if (event.key === 'Escape' && !pending) reset()
          }}
          disabled={pending}
          placeholder={t({
            id: 'admin.settings.domains.sending.emailChannelSettings.supportYourcompanyCom',
            defaultMessage: 'support@yourcompany.com',
          })}
        />
        <div className="flex items-center gap-1">
          <Button type="submit" variant="outline" disabled={!draft || draft === editing || pending}>
            {t(SAVE)}
          </Button>
          {!!rows.length && (
            <Button type="button" size="sm" variant="ghost" disabled={pending} onClick={reset}>
              {t(CANCEL)}
            </Button>
          )}
        </div>
      </div>
      {current?.workflows.length && draft !== editing ? (
        <p className="text-xs text-warning [overflow-wrap:anywhere]">{linkedWarning(current)}</p>
      ) : null}
    </form>
  )
  return (
    <SettingsCard
      title={t({
        id: 'admin.settings.domains.sending.emailChannelSettings.supportInbox',
        defaultMessage: 'Support inbox',
      })}
      description={t(!rows.length && platformAddress ? R.eConfigure : R.eConnect)}
    >
      {!config ? (
        failed ? (
          <p role="alert" className="text-sm text-destructive">
            {t(R.eFail)}
          </p>
        ) : (
          <div aria-busy="true" className="h-24 animate-pulse rounded-md bg-muted" />
        )
      ) : (
        <>
          {platformAddress && <ForwardingDestination address={platformAddress} />}
          {!!rows.length && (
            <div>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-medium">{t(R.eLabel)}</h3>
                {!showEditor && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={pending}
                    onClick={() => open(null)}
                  >
                    <PlusIcon className="size-4" />
                    {t(R.eAdd)}
                  </Button>
                )}
              </div>
              <ul className="mt-1.5 divide-y divide-border/50">
                {rows.map((row) => (
                  <li key={row.address} className="py-2 last:pb-0">
                    {editing === row.address ? (
                      editor
                    ) : (
                      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5">
                        <div className="min-w-0 flex-1 basis-40 space-y-1">
                          <p dir="ltr" className="text-sm font-medium [overflow-wrap:anywhere]">
                            {row.address}
                          </p>
                          {row.byAddress && row.replyFrom && row.replyFrom !== row.address && (
                            <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">
                              {t(row.permitted ? R.eDefaultFrom : R.eRowFallback, {
                                address: row.replyFrom,
                              })}
                            </p>
                          )}
                          <AddressLinks row={row} />
                        </div>
                        <AddressActions
                          row={row}
                          menu={rows.length > 1}
                          disabled={pending || showEditor}
                          edit={() => open(row.address)}
                          remove={() => {
                            setRemoving(row)
                            setActionError(null)
                          }}
                        />
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {showEditor && !current && (
            <div className={rows.length ? 'mt-4' : undefined}>{editor}</div>
          )}
          <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-border/40 pt-4">
            <div className="min-w-0 flex-1 basis-64">
              <p className="text-sm font-medium">
                <FormattedMessage
                  id="admin.settings.domains.sending.emailChannelSettings.unverifiedSenders"
                  defaultMessage="Unverified senders"
                />
              </p>
              <p className="mt-0.5 text-xs text-muted-foreground">
                <FormattedMessage
                  id="admin.settings.domains.sending.emailChannelSettings.quarantineMovesEmailThat"
                  defaultMessage="Quarantine moves email that fails authentication to Spam. Accept lets it in, marked unverified."
                />
              </p>
            </div>
            <div
              role="radiogroup"
              aria-label={intl.formatMessage({
                id: 'admin.settings.domains.sending.emailChannelSettings.unverifiedSenders',
                defaultMessage: 'Unverified senders',
              })}
              className="inline-flex shrink-0 rounded-lg border border-border p-0.5"
            >
              {TRUST_OPTIONS.map((option) => (
                <button
                  key={option.value}
                  type="button"
                  role="radio"
                  aria-checked={inboundTrust === option.value}
                  disabled={pending}
                  onClick={() => {
                    setActionError(null)
                    trust.mutate(option.value, {
                      onError: showError(
                        intl.formatMessage({
                          id: 'admin.settings.domains.sending.emailChannelSettings.trustFailed',
                          defaultMessage: "Couldn't change unverified senders.",
                        })
                      ),
                    })
                  }}
                  className={cn(
                    'rounded-md px-2.5 py-1 text-[13px] font-medium transition-colors',
                    inboundTrust === option.value
                      ? 'bg-muted text-foreground'
                      : 'text-muted-foreground hover:text-foreground'
                  )}
                >
                  {intl.formatMessage(option.label)}
                </button>
              ))}
            </div>
          </div>
          {actionError && (
            <p role="alert" className="mt-3 text-sm text-destructive">
              {actionError}
            </p>
          )}

          {removing && (
            <ConfirmDialog
              open
              onOpenChange={(open) => {
                if (!open) setRemoving(undefined)
              }}
              title={t(R.eRemove, { address: removing.address })}
              description={[t(R.eRemoveHint), linkedWarning(removing)].filter(Boolean).join(' ')}
              confirmLabel={t(REMOVE)}
              variant="destructive"
              isPending={clear.isPending}
              onConfirm={() => {
                setActionError(null)
                clear.mutate(removing.address, {
                  onSuccess: () => toast.success(t(R.eRemoved)),
                  onError: showError(
                    t({
                      id: 'admin.settings.domains.sending.emailChannelSettings.removeForwardingFailed',
                      defaultMessage: "Couldn't remove the forwarding address.",
                    })
                  ),
                })
                setRemoving(undefined)
              }}
            />
          )}
        </>
      )}
    </SettingsCard>
  )
}
