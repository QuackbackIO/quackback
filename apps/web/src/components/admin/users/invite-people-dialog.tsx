import { useIntl, FormattedMessage } from 'react-intl'
import {
  inviteFailureText,
  inviteFormErrorText,
  inviteHeldText,
  inviteSentText,
  type InviteFailure,
  type InviteFormError,
} from './invite-words'
import { ArrowPathIcon } from '@heroicons/react/24/solid'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Textarea } from '@/components/ui/textarea'

export interface InvitePeopleDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  emailsInput: string
  messageInput: string
  emailError: InviteFormError | null
  batchResults: null | { sent: number; held: number; failed: InviteFailure[] }
  sendBusy: boolean
  onEmailsChange: (value: string) => void
  onMessageChange: (value: string) => void
  onSend: () => void
}

/**
 * The portal-invite send form, lifted into a Dialog. State is owned by the
 * parent (PortalInvitesSection or InvitationsView) so the dialog can stay
 * open on partial failure (showing the per-address error list) and reset
 * cleanly on close.
 *
 * Shared between:
 *  - Portal Settings ▸ Email invites (PortalAuthTab)
 *  - /admin/users ▸ Invitations view (InvitationsView)
 */
export function InvitePeopleDialog({
  open,
  onOpenChange,
  emailsInput,
  messageInput,
  emailError,
  batchResults,
  sendBusy,
  onEmailsChange,
  onMessageChange,
  onSend,
}: InvitePeopleDialogProps) {
  const intl = useIntl()
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>
            <FormattedMessage
              id="admin.people.inviteDialog.title"
              defaultMessage="Invite users to the portal"
            />
          </DialogTitle>
          <DialogDescription>
            <FormattedMessage
              id="admin.people.inviteDialog.description"
              defaultMessage="They'll get a magic link to sign in and access the portal, no password needed."
            />
          </DialogDescription>
        </DialogHeader>

        <form
          onSubmit={(e) => {
            e.preventDefault()
            onSend()
          }}
          className="space-y-4"
        >
          <label className="block">
            <span className="text-sm font-medium">
              <FormattedMessage
                id="admin.people.inviteDialog.emails"
                defaultMessage="Email addresses"
              />
            </span>
            <Textarea
              value={emailsInput}
              onChange={(e) => onEmailsChange(e.target.value)}
              placeholder={'alice@acme.com, bob@acme.com\ncarol@acme.com'}
              rows={4}
              className="mt-1.5 font-mono text-sm"
              disabled={sendBusy}
              aria-label={intl.formatMessage({
                id: 'admin.people.inviteDialog.emailsLabel',
                defaultMessage: 'Email addresses to invite',
              })}
              aria-invalid={!!emailError}
              autoFocus
            />
            <span className="text-xs text-muted-foreground mt-1 block">
              <FormattedMessage
                id="admin.people.inviteDialog.emailsHint"
                defaultMessage="Separate addresses with commas, spaces, or newlines. Up to 50 at a time."
              />
            </span>
          </label>

          <label className="block">
            <span className="text-sm font-medium">
              <FormattedMessage
                id="admin.people.inviteDialog.message"
                defaultMessage="Personal message (optional)"
              />
            </span>
            <Textarea
              value={messageInput}
              onChange={(e) => onMessageChange(e.target.value)}
              placeholder={intl.formatMessage({
                id: 'admin.people.inviteDialog.messagePlaceholder',
                defaultMessage: "Hi, we'd love your feedback on the new beta.",
              })}
              rows={3}
              className="mt-1.5 text-sm"
              maxLength={500}
              disabled={sendBusy}
              aria-label={intl.formatMessage({
                id: 'admin.people.inviteDialog.messageLabel',
                defaultMessage: 'Optional personal message',
              })}
            />
          </label>

          {emailError && (
            <p className="text-xs text-destructive" role="alert">
              {inviteFormErrorText(intl, emailError)}
            </p>
          )}

          {/* Only partial-failure results land here — full-success closes
              the dialog before this can render. */}
          {batchResults && batchResults.failed.length > 0 && (
            <div
              className="rounded-md border border-warning/40 bg-warning/10 p-2 text-xs text-warning"
              role="status"
            >
              <p className="font-medium">
                <FormattedMessage
                  id="admin.people.inviteDialog.partial"
                  defaultMessage={'{sent} sent, {failed} failed.'}
                  values={{ sent: batchResults.sent, failed: batchResults.failed.length }}
                />
                {batchResults.held > 0 && <> {inviteHeldText(intl, batchResults.held)}</>}
              </p>
              <ul className="mt-1 list-disc ps-4 space-y-0.5">
                {batchResults.failed.map((f) => (
                  <li key={f.email}>
                    <FormattedMessage
                      id="admin.people.inviteDialog.failure"
                      defaultMessage="{email}: {reason}"
                      values={{
                        email: (
                          <span className="font-mono" dir="ltr">
                            {f.email}
                          </span>
                        ),
                        reason: inviteFailureText(intl, f),
                      }}
                    />
                  </li>
                ))}
              </ul>
              <p className="mt-1.5">
                <FormattedMessage
                  id="admin.people.inviteDialog.retryHint"
                  defaultMessage="The failed addresses have been kept in the field above. Fix them and try again."
                />
              </p>
            </div>
          )}

          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              <FormattedMessage id="admin.people.inviteDialog.cancel" defaultMessage="Cancel" />
            </Button>
            <Button type="submit" disabled={sendBusy || !emailsInput.trim()}>
              {sendBusy ? <ArrowPathIcon className="me-2 h-3 w-3 animate-spin" /> : null}
              <FormattedMessage id="admin.people.inviteDialog.send" defaultMessage="Send invites" />
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

/**
 * The brief notice after every address was invited: how many invitations went
 * out, and how many are held until the daily invitation limit allows.
 */
export function InviteSentNotice({ sent, held }: { sent: number; held: number }) {
  const intl = useIntl()
  return (
    <p className="text-xs" role="status">
      {sent > 0 && <span className="text-success">{inviteSentText(intl, sent)}</span>}
      {sent > 0 && held > 0 && ' '}
      {held > 0 && <span className="text-muted-foreground">{inviteHeldText(intl, held)}</span>}
    </p>
  )
}
