import { FormattedMessage, useIntl } from 'react-intl'
import { useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Button } from '@/components/ui/button'
import { ConfirmDialog } from '@/components/shared/confirm-dialog'
import { signOut } from '@/lib/client/auth-client'
import {
  getCloudOwnerEmailFn,
  leaveCloudWorkspaceFn,
  transferWorkspaceOwnershipFn,
} from '@/lib/server/functions/ownership'
import { cloudMembershipActions } from './workspace-ownership'
import { useBillingEnabled } from '@/lib/client/hooks/use-root-context'
import { errorText } from '@/lib/client/error-text'

export function CloudOwnershipActions({
  memberEmails,
  sessionEmail,
}: {
  memberEmails: string[]
  sessionEmail: string | null
}) {
  const intl = useIntl()
  const billingEnabled = useBillingEnabled()
  const ownerQuery = useQuery({
    queryKey: ['admin', 'cloud-owner'],
    queryFn: () => getCloudOwnerEmailFn(),
    enabled: Boolean(billingEnabled),
  })
  const [toEmail, setToEmail] = useState('')
  const [transferOpen, setTransferOpen] = useState(false)
  const [leaveOpen, setLeaveOpen] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const actions = cloudMembershipActions({
    billingEnabled: Boolean(billingEnabled),
    ownerEmail: ownerQuery.data ?? null,
    currentEmail: sessionEmail,
  })
  const owner = ownerQuery.data?.trim().toLowerCase() ?? null
  const teammates = useMemo(
    () =>
      memberEmails
        .map((email) => email.trim().toLowerCase())
        .filter((email) => email && email !== owner),
    [memberEmails, owner]
  )

  if (!actions.showTransfer && !actions.showLeave) return null

  async function transfer() {
    if (!toEmail) return
    setBusy(true)
    setError(null)
    try {
      await transferWorkspaceOwnershipFn({ data: { toEmail } })
      window.location.reload()
    } catch (err) {
      setError(
        errorText(
          err,
          intl.formatMessage({
            id: 'admin.settings.workspace.cloudOwnershipActions.transferFailed',
            defaultMessage: 'Could not transfer',
          })
        )
      )
      setBusy(false)
      setTransferOpen(false)
    }
  }

  async function leave() {
    setBusy(true)
    setError(null)
    try {
      await leaveCloudWorkspaceFn({ data: {} })
      await signOut()
      window.location.assign('/')
    } catch (err) {
      setError(
        errorText(
          err,
          intl.formatMessage({
            id: 'admin.settings.workspace.cloudOwnershipActions.leaveFailed',
            defaultMessage: 'Could not leave',
          })
        )
      )
      setBusy(false)
      setLeaveOpen(false)
    }
  }

  return (
    <div className="flex flex-col gap-2">
      {error ? <p className="text-sm text-destructive">{error}</p> : null}
      {actions.showTransfer && teammates.length > 0 ? (
        <div className="flex flex-wrap items-center gap-2">
          <label htmlFor="transfer-owner" className="text-[13px]">
            <FormattedMessage
              id="admin.settings.workspace.cloudOwnershipActions.transferTo"
              defaultMessage="Transfer to"
            />
          </label>
          <select
            id="transfer-owner"
            className="h-8 rounded-md border bg-background px-2 text-[13px]"
            value={toEmail}
            onChange={(event) => setToEmail(event.target.value)}
          >
            <option value="">
              <FormattedMessage
                id="admin.settings.workspace.cloudOwnershipActions.chooseATeammate"
                defaultMessage="Choose a teammate"
              />
            </option>
            {teammates.map((email) => (
              <option key={email} value={email}>
                {email}
              </option>
            ))}
          </select>
          <Button size="sm" disabled={busy || !toEmail} onClick={() => setTransferOpen(true)}>
            <FormattedMessage
              id="admin.settings.workspace.cloudOwnershipActions.transferOwnership"
              defaultMessage="Transfer ownership"
            />
          </Button>
        </div>
      ) : null}
      {actions.showLeave ? (
        <Button size="sm" variant="outline" disabled={busy} onClick={() => setLeaveOpen(true)}>
          <FormattedMessage
            id="admin.settings.workspace.cloudOwnershipActions.leaveWorkspace"
            defaultMessage="Leave workspace"
          />
        </Button>
      ) : null}
      <ConfirmDialog
        open={transferOpen}
        onOpenChange={setTransferOpen}
        title={intl.formatMessage({
          id: 'admin.settings.workspace.cloudOwnershipActions.transferOwnership2',
          defaultMessage: 'Transfer ownership?',
        })}
        description={intl.formatMessage(
          {
            id: 'admin.settings.workspace.cloudOwnershipActions.transferDescription',
            defaultMessage: '{email} will become the owner of this workspace.',
          },
          { email: toEmail }
        )}
        confirmLabel={
          busy
            ? intl.formatMessage({
                id: 'admin.settings.workspace.cloudOwnershipActions.transferring',
                defaultMessage: 'Transferring…',
              })
            : intl.formatMessage({
                id: 'admin.settings.workspace.cloudOwnershipActions.transferOwnership',
                defaultMessage: 'Transfer ownership',
              })
        }
        isPending={busy}
        onConfirm={transfer}
      />
      <ConfirmDialog
        open={leaveOpen}
        onOpenChange={setLeaveOpen}
        title={intl.formatMessage({
          id: 'admin.settings.workspace.cloudOwnershipActions.leaveThisWorkspace',
          defaultMessage: 'Leave this workspace?',
        })}
        description={intl.formatMessage({
          id: 'admin.settings.workspace.cloudOwnershipActions.youWillLoseAccess',
          defaultMessage: 'You will lose access to this workspace. The owner stays.',
        })}
        variant="destructive"
        confirmLabel={
          busy
            ? intl.formatMessage({
                id: 'admin.settings.workspace.cloudOwnershipActions.leaving',
                defaultMessage: 'Leaving…',
              })
            : intl.formatMessage({
                id: 'admin.settings.workspace.cloudOwnershipActions.leaveWorkspace',
                defaultMessage: 'Leave workspace',
              })
        }
        isPending={busy}
        onConfirm={leave}
      />
    </div>
  )
}
