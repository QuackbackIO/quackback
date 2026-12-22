import { useIntl, FormattedMessage } from 'react-intl'
import { useEffect, useRef, useState } from 'react'
import { ArrowPathIcon } from '@heroicons/react/24/solid'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { getPortalInviteLinkFn } from '@/lib/server/functions/portal-invites'
import { cn } from '@/lib/shared/utils'
import { LocalDate } from '@/components/ui/local-date'
import { getTimeAgo } from '@/components/ui/time-ago'
import type { PortalInvite } from './use-portal-invites'

const INVITE_DATE: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric' }

export function InviteStatusBadge({ status }: { status: string | null }) {
  switch (status) {
    case 'pending':
      return (
        <Badge variant="outline" className="text-[11px] px-1.5 py-0">
          <FormattedMessage id="admin.people.inviteRow.pending" defaultMessage="Pending" />
        </Badge>
      )
    case 'held':
      return (
        <Badge variant="secondary" className="text-[11px] px-1.5 py-0">
          <FormattedMessage id="admin.people.inviteRow.held" defaultMessage="Held" />
        </Badge>
      )
    case 'accepted':
      return (
        <Badge variant="outline" className="border-success/40 text-success text-[11px] px-1.5 py-0">
          <FormattedMessage id="admin.people.inviteRow.accepted" defaultMessage="Accepted" />
        </Badge>
      )
    case 'canceled':
      return (
        <Badge variant="secondary" className="text-[11px] px-1.5 py-0">
          <FormattedMessage id="admin.people.inviteRow.revoked" defaultMessage="Revoked" />
        </Badge>
      )
    case 'expired':
      return (
        <Badge variant="destructive" className="text-[11px] px-1.5 py-0">
          <FormattedMessage id="admin.people.inviteRow.expired" defaultMessage="Expired" />
        </Badge>
      )
    default:
      return (
        <Badge variant="outline" className="text-[11px] px-1.5 py-0">
          {status ?? (
            <FormattedMessage id="admin.people.inviteRow.unknown" defaultMessage="Unknown" />
          )}
        </Badge>
      )
  }
}

interface InviteRowProps {
  invite: PortalInvite
  onRevoke: (id: string) => Promise<void>
  onResend: (id: string) => Promise<void>
  revoking: boolean
  resending: boolean
}

/**
 * One row in the portal-invites list. Pending invites show Copy-link /
 * Resend / Revoke actions. A held invite has no link yet and can only be
 * revoked. Show the expiry time on expired rows. Invitations revoked on
 * hold have no send date.
 *
 * The Revoke button uses an inline "confirm" two-step (avoids a dialog
 * for a per-row destructive action). Copy-link mints a fresh magic-link
 * URL (valid for the invite's lifetime) so admins can hand it to invitees
 * out of band when SMTP isn't reachable.
 */
export function InviteRow({ invite, onRevoke, onResend, revoking, resending }: InviteRowProps) {
  const intl = useIntl()
  const [confirmRevoke, setConfirmRevoke] = useState(false)
  const [copyState, setCopyState] = useState<'idle' | 'copying' | 'copied' | 'error'>('idle')
  // When the clipboard write is blocked (denied permission, unfocused doc), the
  // link the server already minted (and revoked the prior one for) must still
  // reach the admin — surface it here for manual copy rather than losing it.
  const [fallbackLink, setFallbackLink] = useState<string | null>(null)
  const sentDate = invite.lastSentAt ?? invite.createdAt
  const held = invite.status === 'held'
  const revokedOnHold = invite.status === 'canceled' && !invite.lastSentAt
  const copyStateTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const clearCopyStateTimeout = () => {
    if (copyStateTimeoutRef.current !== null) {
      clearTimeout(copyStateTimeoutRef.current)
      copyStateTimeoutRef.current = null
    }
  }

  useEffect(() => {
    return () => {
      clearCopyStateTimeout()
    }
  }, [])

  const handleRevokeClick = () => {
    if (!confirmRevoke) {
      setConfirmRevoke(true)
      return
    }
    setConfirmRevoke(false)
    void onRevoke(invite.id)
  }

  const handleCopyLink = async () => {
    if (copyState === 'copying') return
    clearCopyStateTimeout()
    setCopyState('copying')
    setFallbackLink(null)

    let link: string
    try {
      const result = await getPortalInviteLinkFn({ data: { inviteId: invite.id } })
      link = result.inviteLink
    } catch {
      setCopyState('error')
      copyStateTimeoutRef.current = setTimeout(() => {
        setCopyState('idle')
        copyStateTimeoutRef.current = null
      }, 3000)
      return
    }

    // The link is already minted server-side (and the prior one revoked), so a
    // clipboard failure must not lose it — fall back to showing it for manual copy.
    try {
      await navigator.clipboard.writeText(link)
      setCopyState('copied')
      copyStateTimeoutRef.current = setTimeout(() => {
        setCopyState('idle')
        copyStateTimeoutRef.current = null
      }, 3000)
    } catch {
      setFallbackLink(link)
      setCopyState('idle')
    }
  }

  return (
    <li className="rounded-md border border-border/50 bg-muted/20 px-3 py-2">
      <div className="flex items-center justify-between gap-3 max-sm:flex-wrap max-sm:gap-y-1">
        <div className="min-w-0 flex-1 max-sm:basis-full">
          <p className="truncate text-sm" dir="auto">
            {invite.email}
          </p>
          {!revokedOnHold && (
            <p className="mt-0.5 text-xs text-muted-foreground">
              {held ? (
                <FormattedMessage
                  id="admin.people.inviteRow.heldHint"
                  defaultMessage="Over today's invitation limit. It is sent automatically when the limit allows."
                />
              ) : invite.status === 'expired' ? (
                <FormattedMessage
                  id="admin.settings.workspace.pendingInvitations.expiredAgo"
                  defaultMessage="Expired {time}"
                  values={{ time: getTimeAgo(invite.expiresAt, intl.locale) }}
                />
              ) : (
                <FormattedMessage
                  id="admin.people.inviteRow.sent"
                  defaultMessage={'Sent {date}'}
                  values={{ date: <LocalDate date={sentDate} options={INVITE_DATE} /> }}
                />
              )}
            </p>
          )}
        </div>
        <InviteStatusBadge status={invite.status} />
        {(invite.status === 'pending' || held) && (
          <div className="flex shrink-0 items-center gap-1 max-sm:max-w-full max-sm:flex-wrap">
            {!held && (
              <>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => void handleCopyLink()}
                  disabled={copyState === 'copying' || revoking || resending}
                  className="h-7 px-2 text-xs"
                  title={intl.formatMessage({
                    id: 'admin.people.inviteRow.copyHint',
                    defaultMessage: 'Mint a fresh sign-in link and copy it to your clipboard',
                  })}
                >
                  {copyState === 'copying' && (
                    <ArrowPathIcon className="me-1 h-3.5 w-3.5 animate-spin" />
                  )}
                  {copyState === 'copied'
                    ? intl.formatMessage({
                        id: 'admin.people.inviteRow.copied',
                        defaultMessage: 'Link copied',
                      })
                    : copyState === 'error'
                      ? intl.formatMessage({
                          id: 'admin.people.inviteRow.copyFailed',
                          defaultMessage: 'Copy failed',
                        })
                      : intl.formatMessage({
                          id: 'admin.people.inviteRow.copy',
                          defaultMessage: 'Copy link',
                        })}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => void onResend(invite.id)}
                  disabled={resending || revoking}
                  className="h-7 px-2 text-xs"
                >
                  {resending ? (
                    <ArrowPathIcon className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <FormattedMessage id="admin.people.inviteRow.resend" defaultMessage="Resend" />
                  )}
                </Button>
              </>
            )}
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={handleRevokeClick}
              disabled={resending || revoking}
              className={cn(
                'h-7 px-2 text-xs',
                confirmRevoke
                  ? 'border border-destructive/40 text-destructive hover:bg-destructive/10'
                  : 'text-muted-foreground hover:text-destructive'
              )}
            >
              {revoking ? (
                <ArrowPathIcon className="h-3.5 w-3.5 animate-spin" />
              ) : confirmRevoke ? (
                <FormattedMessage
                  id="admin.people.inviteRow.confirmRevoke"
                  defaultMessage="Confirm revoke"
                />
              ) : (
                <FormattedMessage id="admin.people.inviteRow.revoke" defaultMessage="Revoke" />
              )}
            </Button>
          </div>
        )}
      </div>
      {fallbackLink && (
        <div className="mt-2 space-y-1">
          <p className="text-xs text-muted-foreground">
            <FormattedMessage
              id="admin.people.inviteRow.copyManually"
              defaultMessage="Couldn't copy automatically. Select and copy this link:"
            />
          </p>
          <input
            readOnly
            value={fallbackLink}
            onFocus={(e) => e.currentTarget.select()}
            className="w-full rounded border border-border/50 bg-background px-2 py-1 font-mono text-xs"
          />
        </div>
      )}
    </li>
  )
}
