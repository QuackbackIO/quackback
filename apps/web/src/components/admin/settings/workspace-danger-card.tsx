import { FormattedMessage, useIntl } from 'react-intl'
import { useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import { Link } from '@tanstack/react-router'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { DAY_WITH_YEAR, useLocalDateFormatter } from '@/components/ui/local-date'
import { ConfirmDialog } from '@/components/shared/confirm-dialog'
import { SettingRow, SettingRows } from '@/components/admin/settings/setting-row'
import { SettingsCard } from '@/components/admin/settings/settings-card'
import {
  previewWorkspaceDeletionFn,
  wipeCloudWorkspaceFn,
} from '@/lib/server/functions/workspace-wipe'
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
  const formatDay = useLocalDateFormatter()
  const [wipeOpen, setWipeOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [typed, setTyped] = useState('')

  const [preview, setPreview] = useState<Awaited<ReturnType<typeof previewWorkspaceDeletionFn>>>()
  // Billing could not be stopped, so nothing was deleted: the dialog stays open to retry.
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    if (!wipeOpen || !cloudEnabled) return
    let current = true
    void previewWorkspaceDeletionFn()
      .catch(() => null)
      .then((result) => {
        if (current) setPreview(result)
      })
    return () => {
      current = false
    }
  }, [wipeOpen, cloudEnabled])

  if (!cloudEnabled) return null

  const expected = workspaceName?.trim() || 'delete'
  const confirmed = typed.trim() === expected

  const name =
    workspaceName?.trim() ||
    intl.formatMessage({
      id: 'admin.settings.workspace.workspaceDangerCard.workspace',
      defaultMessage: 'this workspace',
    })
  const host = preview?.host || (typeof window !== 'undefined' ? window.location.hostname : '')
  const plan =
    preview?.planName ||
    intl.formatMessage({
      id: 'admin.settings.workspace.workspaceDangerCard.paid',
      defaultMessage: 'paid',
    })
  function date(value?: string | null) {
    if (!value || Date.parse(value) <= Date.now() || !Number.isFinite(Date.parse(value)))
      return null
    return formatDay(value, DAY_WITH_YEAR)
  }
  const end = date(preview?.endsAt)
  // A plan can outlast the restore window: a year paid up front, or a month
  // that renewed the day before. The list stays in date order either way.
  const endsAfterPurge = Boolean(
    end && preview && Date.parse(preview.endsAt!) > Date.parse(preview.purgeAt)
  )

  const owed = preview?.openInvoice
    ? intl.formatMessage({
        id: 'admin.settings.workspace.workspaceDangerCard.invoiceDue',
        defaultMessage: "Your plan won't renew. Your unpaid invoice is still due.",
      })
    : undefined
  // The day a paid plan ends, when both the plan and the day can be named.
  const planEnd = preview?.paid && preview.planName ? end : null
  // Shown when the control plane did not answer too, so it says "any".
  const planRow =
    preview === undefined || preview?.paid === false ? null : planEnd ? (
      <TimelineRow
        date={planEnd}
        title={intl.formatMessage(
          {
            id: 'admin.settings.workspace.workspaceDangerCard.ends',
            defaultMessage: 'Your {plan} plan ends',
          },
          { plan }
        )}
        detail={
          owed ??
          intl.formatMessage({
            id: 'admin.settings.workspace.workspaceDangerCard.charges',
            defaultMessage: "Your plan won't renew, and you won't be billed for it again.",
          })
        }
      />
    ) : (
      <TimelineRow
        title={intl.formatMessage({
          id: 'admin.settings.workspace.workspaceDangerCard.noRenew',
          defaultMessage:
            "Any paid plan won't renew. It stops at the end of the current billing period.",
        })}
        detail={owed}
      />
    )

  async function wipe() {
    setBusy(true)
    setFailed(false)
    setError(null)
    try {
      const result = await wipeCloudWorkspaceFn({ data: { confirm: 'wipe' } })
      if (result.wiped === false) {
        setFailed(true)
        setBusy(false)
        return
      }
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
      setOpen(false)
    }
  }

  function setOpen(open: boolean) {
    setWipeOpen(open)
    if (open) setError(null)
    else {
      setTyped('')
      setPreview(undefined)
      setFailed(false)
    }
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
      {error ? (
        <p role="alert" className="mt-2 text-sm text-destructive">
          {error}
        </p>
      ) : null}
      <ConfirmDialog
        open={wipeOpen}
        onOpenChange={setOpen}
        title={intl.formatMessage(
          {
            id: 'admin.settings.workspace.workspaceDangerCard.deleteNamed',
            defaultMessage: 'Delete {name}?',
          },
          { name }
        )}
        cancelLabel={intl.formatMessage({
          id: 'admin.settings.workspace.workspaceDangerCard.keep',
          defaultMessage: 'Keep workspace',
        })}
        variant="destructive"
        confirmLabel={
          busy
            ? intl.formatMessage({
                id: 'admin.settings.workspace.workspaceDangerCard.deleting',
                defaultMessage: 'Deleting…',
              })
            : failed
              ? intl.formatMessage({
                  id: 'admin.settings.workspace.workspaceDangerCard.retry',
                  defaultMessage: 'Try again',
                })
              : preview?.paid
                ? intl.formatMessage({
                    id: 'admin.settings.workspace.workspaceDangerCard.cancelPlan',
                    defaultMessage: 'Cancel plan and delete workspace',
                  })
                : intl.formatMessage({
                    id: 'admin.settings.workspace.workspaceDangerCard.deleteWorkspaceButton',
                    defaultMessage: 'Delete workspace',
                  })
        }
        isPending={busy}
        confirmDisabled={!confirmed || preview === undefined}
        wrapActions
        onConfirm={wipe}
      >
        <div className="space-y-3 [overflow-wrap:anywhere]">
          {failed && (
            <div role="alert" className="rounded-lg border border-destructive p-3 text-sm">
              <strong>
                {intl.formatMessage({
                  id: 'admin.settings.workspace.workspaceDangerCard.failureTitle',
                  defaultMessage: 'Nothing was deleted',
                })}
              </strong>
              <p>
                {intl.formatMessage(
                  {
                    id: 'admin.settings.workspace.workspaceDangerCard.failureBody',
                    defaultMessage:
                      "We couldn't confirm that your {plan} plan will end, so {name} is still live. Try again, or contact support.",
                  },
                  { plan, name }
                )}
              </p>
            </div>
          )}
          <ol className="divide-y rounded-lg border text-sm" aria-busy={preview === undefined}>
            <TimelineRow
              date={intl.formatMessage({
                id: 'admin.settings.workspace.workspaceDangerCard.today',
                defaultMessage: 'Today',
              })}
              title={intl.formatMessage({
                id: 'admin.settings.workspace.workspaceDangerCard.offline',
                defaultMessage: 'Goes offline for everyone',
              })}
              detail={intl.formatMessage(
                {
                  id: 'admin.settings.workspace.workspaceDangerCard.services',
                  defaultMessage: 'Your portal, widget and {host} stop working.',
                },
                { host }
              )}
            />
            {!endsAfterPurge && planRow}
            <TimelineRow
              date={
                date(preview?.purgeAt) ??
                intl.formatMessage(
                  {
                    id: 'admin.settings.workspace.workspaceDangerCard.grace',
                    defaultMessage: 'In {days} days',
                  },
                  { days: RESTORE_WINDOW_DAYS }
                )
              }
              title={intl.formatMessage({
                id: 'admin.settings.workspace.workspaceDangerCard.permanent',
                defaultMessage: 'Permanently deleted',
              })}
              detail={
                planEnd
                  ? intl.formatMessage({
                      id: 'admin.settings.workspace.workspaceDangerCard.restorePaid',
                      defaultMessage:
                        'Until then you can restore it from your dashboard. Restore it before your plan ends, and your plan renews again.',
                    })
                  : intl.formatMessage({
                      id: 'admin.settings.workspace.workspaceDangerCard.restore',
                      defaultMessage: 'Until then you can restore it from your dashboard.',
                    })
              }
            />
            {endsAfterPurge && planRow}
          </ol>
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

function TimelineRow({ date, title, detail }: { date?: string; title: string; detail?: string }) {
  return (
    <li className="grid gap-1 p-3 sm:grid-cols-[7rem_1fr]">
      <span className="text-muted-foreground">{date}</span>
      <div>
        <strong>{title}</strong>
        {detail && <p className="text-muted-foreground">{detail}</p>}
      </div>
    </li>
  )
}
