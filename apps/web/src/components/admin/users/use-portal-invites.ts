import { useEffect, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  sendPortalInviteFn,
  cancelPortalInviteFn,
  resendPortalInviteFn,
} from '@/lib/server/functions/portal-invites'
import {
  PORTAL_INVITES_QUERY_KEY,
  portalInvitesQueryOptions,
  type PortalInvite,
} from '@/lib/client/queries/portal-invites'
import {
  inviteSendOutcome,
  type InviteActionError,
  type InviteFailure,
  type InviteFormError,
} from './invite-words'

export { PORTAL_INVITES_QUERY_KEY, type PortalInvite }

/**
 * Loose-email syntax check used for client-side validation in the send form.
 * Server-side validation is the source of truth — this only catches obvious
 * typos before the round-trip.
 */
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

function parseEmailList(raw: string): string[] {
  return raw
    .split(/[,;\s]+/)
    .map((s) => s.trim())
    .filter(Boolean)
}

function partitionValidEmails(items: string[]): { valid: string[]; invalid: string[] } {
  const valid: string[] = []
  const invalid: string[] = []
  for (const item of items) {
    // Normalize valid addresses to lowercase to match the server's
    // insert path — otherwise the failed-list rendering and any retry
    // workflow drift from what the server actually stored.
    if (EMAIL_RE.test(item)) valid.push(item.toLowerCase())
    else invalid.push(item)
  }
  return { valid, invalid }
}

/**
 * Shared state machine + actions for the portal-invite UIs. Both the Portal
 * Settings invite section and the /admin/users Invitations view consume
 * this so the dialog, count summary, and row actions stay in lock-step.
 *
 * - `invites`/counts: live list driven by `fetchPortalInvitesFn`.
 * - `dialogOpen` + form state: the send dialog lives here so closing it
 *   resets cleanly and partial-failure can keep it open with the failed
 *   addresses re-populated.
 * - `handleSend` returns the per-address results so the caller can decide
 *   what to show (we close on full success, keep open on partial fail).
 * - `handleResend`/`handleRevoke`: row actions, with per-row busy state.
 */
export interface UsePortalInvitesOptions {
  /**
   * Whether to actually fire the `fetchPortalInvitesFn` query. The
   * underlying server fn requires `roles: ['admin']` and will 403 for
   * `member` / `user`. UsersContainer mounts this hook for every
   * /admin/users render (even non-admin members hitting the page),
   * so callers MUST gate the query on the caller's role to avoid
   * console-noisy 403s on every page load.
   *
   * Defaults to `true` so existing call sites that knew they were
   * admin-scoped (PortalAuthTab inside Settings, which is admin-only)
   * keep working without change.
   */
  enabled?: boolean
}

export function usePortalInvites(options: UsePortalInvitesOptions = {}) {
  const { enabled = true } = options
  const queryClient = useQueryClient()

  const query = useQuery({ ...portalInvitesQueryOptions(), enabled })

  const invites = query.data ?? []
  // A held invitation is waiting to be sent, so it counts with the pending ones.
  const pendingCount = invites.filter((i) => i.status === 'pending' || i.status === 'held').length
  const acceptedCount = invites.filter((i) => i.status === 'accepted').length
  const expiredCount = invites.filter((i) => i.status === 'expired').length
  const canceledCount = invites.filter((i) => i.status === 'canceled').length

  const refetch = () => queryClient.invalidateQueries({ queryKey: PORTAL_INVITES_QUERY_KEY })

  // ---------- Send dialog state ----------
  const [dialogOpen, setDialogOpen] = useState(false)
  const [emailsInput, setEmailsInput] = useState('')
  const [messageInput, setMessageInput] = useState('')
  const [emailError, setEmailError] = useState<InviteFormError | null>(null)
  const [batchResults, setBatchResults] = useState<null | {
    sent: number
    held: number
    failed: InviteFailure[]
  }>(null)
  const [sendBusy, setSendBusy] = useState(false)
  // What the last full send did, for its brief notice: how many invites went
  // out and how many are held until the daily limit allows.
  const [lastSentSummary, setLastSentSummary] = useState<{ sent: number; held: number } | null>(
    null
  )

  // The notice clears itself. Tying the timer to the summary means a newer
  // notice is never cut short by an older one's timer, and none outlives
  // the component.
  useEffect(() => {
    if (!lastSentSummary) return
    const timer = setTimeout(() => setLastSentSummary(null), 4000)
    return () => clearTimeout(timer)
  }, [lastSentSummary])

  // Tracks any pending fade-out timers (lastSentSummary, resendConfirm)
  // so we can cancel them on unmount — otherwise the timeout fires
  // setState on a torn-down hook (three live consumer components mount
  // this hook today, so a single send leaks per navigation).
  const timerRefs = useRef<Set<ReturnType<typeof setTimeout>>>(new Set())
  useEffect(() => {
    const timers = timerRefs.current
    return () => {
      timers.forEach((t) => clearTimeout(t))
      timers.clear()
    }
  }, [])
  const trackedSetTimeout = (cb: () => void, ms: number) => {
    const t = setTimeout(() => {
      timerRefs.current.delete(t)
      cb()
    }, ms)
    timerRefs.current.add(t)
    return t
  }

  const handleDialogChange = (next: boolean) => {
    setDialogOpen(next)
    if (!next) {
      setEmailsInput('')
      setMessageInput('')
      setEmailError(null)
      setBatchResults(null)
      // Clear the success summary so reopening within the fade window
      // doesn't render a stale "Sent N invites" banner above the new
      // send. The summary's autoclear timer is also still in-flight;
      // it'll no-op when it fires.
      setLastSentSummary(null)
    }
  }

  const openDialog = () => setDialogOpen(true)

  const handleSend = async () => {
    if (sendBusy) return
    setEmailError(null)
    setBatchResults(null)

    const raw = parseEmailList(emailsInput)
    if (raw.length === 0) {
      setEmailError({ kind: 'empty' })
      return
    }
    if (raw.length > 50) {
      setEmailError({ kind: 'tooMany' })
      return
    }
    const { valid, invalid } = partitionValidEmails(raw)
    if (invalid.length > 0) {
      setEmailError({ kind: 'invalid', emails: invalid })
      return
    }

    setSendBusy(true)
    try {
      const message = messageInput.trim() || undefined
      const result = await sendPortalInviteFn({ data: { emails: valid, message } })
      const { sent, held, failed } = inviteSendOutcome(result.results)
      if (sent + held > 0) {
        void refetch()
      }
      // Full success → close + brief inline summary. Partial fail → keep
      // open with only the failed addresses in the textarea so retry sends
      // only those.
      if (failed.length === 0) {
        // Close first: closing clears any earlier summary, so setting this
        // one afterwards is what leaves it on screen.
        handleDialogChange(false)
        setLastSentSummary({ sent, held })
      } else {
        setBatchResults({ sent, held, failed })
        setEmailsInput(failed.map((f) => f.email).join(', '))
      }
    } catch (err) {
      setEmailError({ kind: 'failed', error: err })
    } finally {
      setSendBusy(false)
    }
  }

  // ---------- Row actions ----------
  const [resendingId, setResendingId] = useState<string | null>(null)
  const [revokingId, setRevokingId] = useState<string | null>(null)
  const [actionError, setActionError] = useState<InviteActionError | null>(null)
  const [resendConfirm, setResendConfirm] = useState<string | null>(null)

  const handleResend = async (id: string) => {
    setActionError(null)
    setResendingId(id)
    setResendConfirm(null)
    try {
      await resendPortalInviteFn({ data: { inviteId: id } })
      setResendConfirm(id)
      void refetch()
      trackedSetTimeout(() => setResendConfirm((prev) => (prev === id ? null : prev)), 3000)
    } catch (err) {
      setActionError({ kind: 'resend', error: err })
    } finally {
      setResendingId(null)
    }
  }

  const handleRevoke = async (id: string) => {
    setActionError(null)
    setRevokingId(id)
    try {
      await cancelPortalInviteFn({ data: { inviteId: id } })
      void refetch()
    } catch (err) {
      setActionError({ kind: 'revoke', error: err })
    } finally {
      setRevokingId(null)
    }
  }

  return {
    // data
    invites,
    isLoading: query.isLoading,
    pendingCount,
    acceptedCount,
    expiredCount,
    canceledCount,
    // dialog
    dialogOpen,
    openDialog,
    onOpenChange: handleDialogChange,
    emailsInput,
    messageInput,
    emailError,
    batchResults,
    sendBusy,
    onEmailsChange: (v: string) => {
      setEmailsInput(v)
      if (emailError) setEmailError(null)
    },
    onMessageChange: setMessageInput,
    onSend: () => void handleSend(),
    lastSentSummary,
    // row actions
    resendingId,
    revokingId,
    actionError,
    resendConfirm,
    handleResend,
    handleRevoke,
  }
}
