import { FormattedMessage, useIntl } from 'react-intl'
import { useState } from 'react'
import type { ReactNode } from 'react'
import { Link } from '@tanstack/react-router'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { ConfirmDialog } from '@/components/shared/confirm-dialog'
import { SettingRow, SettingRows } from '@/components/admin/settings/setting-row'
import { SettingsCard } from '@/components/admin/settings/settings-card'
import { wipeCloudWorkspaceFn } from '@/lib/server/functions/workspace-wipe'
import { errorText } from '@/lib/client/error-text'

/** How long Quackback Cloud keeps a deleted workspace restorable. Set by the control plane. */
const RESTORE_WINDOW_DAYS = 30

/** The irreversible workspace-wide action; absent when the deployment offers none. */
export function WorkspaceDangerCard({
  cloudEnabled,
  workspaceName,
}: {
  cloudEnabled: boolean
  /** Typed back to confirm. Without one, the word "delete" is typed instead. */
  workspaceName?: string
}) {
  const intl = useIntl()
  const [wipeOpen, setWipeOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [typed, setTyped] = useState('')

  if (!cloudEnabled) return null

  const expected = workspaceName?.trim() || 'delete'
  const confirmed = typed.trim() === expected

  async function wipe() {
    setBusy(true)
    setError(null)
    try {
      const result = await wipeCloudWorkspaceFn({ data: { confirm: 'wipe' } })
      window.location.assign(result.dashboardUrl)
    } catch (err) {
      setError(
        errorText(
          err,
          intl.formatMessage({
            id: 'admin.settings.workspace.workspaceDangerCard.deleteFailed',
            defaultMessage: 'Could not delete this workspace',
          })
        )
      )
      setBusy(false)
      setWipeOpen(false)
    }
  }

  function setOpen(open: boolean) {
    setWipeOpen(open)
    if (!open) setTyped('')
  }

  return (
    <SettingsCard
      variant="danger"
      title={intl.formatMessage({
        id: 'admin.settings.workspace.workspaceDangerCard.dangerZone',
        defaultMessage: 'Danger zone',
      })}
    >
      <SettingRows>
        <SettingRow
          label={intl.formatMessage({
            id: 'admin.settings.workspace.workspaceDangerCard.deleteWorkspace',
            defaultMessage: 'Delete workspace',
          })}
          description={intl.formatMessage(
            {
              id: 'admin.settings.workspace.workspaceDangerCard.deleteDescription',
              defaultMessage:
                "Takes this workspace offline. You can restore it from your Quackback dashboard for {days} days, then it's permanently deleted.",
            },
            { days: RESTORE_WINDOW_DAYS }
          )}
          control={
            <Button
              size="sm"
              variant="outline-destructive"
              disabled={busy}
              onClick={() => setOpen(true)}
            >
              <FormattedMessage
                id="admin.settings.workspace.workspaceDangerCard.deleteWorkspace2"
                defaultMessage="Delete workspace"
              />
            </Button>
          }
        />
      </SettingRows>
      {error ? <p className="mt-2 text-sm text-destructive">{error}</p> : null}
      <ConfirmDialog
        open={wipeOpen}
        onOpenChange={setOpen}
        title={intl.formatMessage({
          id: 'admin.settings.workspace.workspaceDangerCard.deleteWorkspace3',
          defaultMessage: 'Delete workspace?',
        })}
        description={intl.formatMessage(
          {
            id: 'admin.settings.workspace.workspaceDangerCard.confirmDescription',
            defaultMessage:
              "It goes offline straight away for everyone, including your portal, widget and custom domain. You can restore it from your Quackback dashboard for {days} days. After that it's permanently deleted. A paid plan won't renew.",
          },
          { days: RESTORE_WINDOW_DAYS }
        )}
        variant="destructive"
        confirmLabel={
          busy
            ? intl.formatMessage({
                id: 'admin.settings.workspace.workspaceDangerCard.deleting',
                defaultMessage: 'Deleting…',
              })
            : intl.formatMessage({
                id: 'admin.settings.workspace.workspaceDangerCard.deleteWorkspaceButton',
                defaultMessage: 'Delete workspace',
              })
        }
        isPending={busy}
        confirmDisabled={!confirmed}
        onConfirm={wipe}
      >
        <div className="space-y-3">
          <p className="text-sm text-muted-foreground">
            <FormattedMessage
              id="admin.settings.workspace.workspaceDangerCard.needACopy"
              defaultMessage="Need a copy first? <link>Export your data</link> before you delete."
              values={{
                link: (chunks: ReactNode[]) => (
                  <Link
                    to="/admin/settings/imports"
                    className="font-medium text-foreground underline decoration-foreground/30 underline-offset-2"
                  >
                    {chunks}
                  </Link>
                ),
              }}
            />
          </p>
          <label className="block space-y-1.5 text-sm">
            <span>
              <FormattedMessage
                id="admin.settings.workspace.workspaceDangerCard.typeWordToConfirm"
                defaultMessage="Type <b>{word}</b> to confirm"
                values={{
                  word: expected,
                  b: (chunks: ReactNode[]) => <span className="font-semibold">{chunks}</span>,
                }}
              />
            </span>
            <Input
              value={typed}
              onChange={(event) => setTyped(event.target.value)}
              autoComplete="off"
              aria-label={intl.formatMessage(
                {
                  id: 'admin.settings.workspace.workspaceDangerCard.typeToConfirm',
                  defaultMessage: 'Type {word} to confirm',
                },
                { word: expected }
              )}
            />
          </label>
        </div>
      </ConfirmDialog>
    </SettingsCard>
  )
}
