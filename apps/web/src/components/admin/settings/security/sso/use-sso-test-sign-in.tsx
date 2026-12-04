/**
 * Shared SSO test sign-in modal — one instance per `<SsoPage>`, driven
 * through React context so three triggers can open the same modal:
 *
 *   1. the standalone "Test sign-in" button,
 *   2. the "Enable" toggle (gate: enabling SSO needs a valid test),
 *   3. the per-domain "Require SSO" toggle (same gate for enforcement).
 *
 * The gate triggers pass a `reason` (shown in the prompt) and an
 * `onSuccess` callback. `onSuccess` fires on ANY successful test — the
 * server stamps `ssoOidc.lastSuccessfulTestAt` on success, so the
 * originally-attempted action (enable / enforce) will pass its
 * server-side gate. The IdP-returned identity is shown in the result
 * panel for context but does not gate the auto-apply.
 *
 * The popup / polling / postMessage lifecycle is lifted verbatim from
 * the old self-contained `<TestSignInButton>` — only the owner moved.
 */

import { FormattedMessage, useIntl, type IntlShape, type MessageDescriptor } from 'react-intl'
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useReducer,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { useServerFn } from '@tanstack/react-start'
import { useQueryClient } from '@tanstack/react-query'
import {
  ArrowPathIcon,
  CheckCircleIcon,
  ExclamationTriangleIcon,
  MinusCircleIcon,
} from '@heroicons/react/24/solid'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { errorText } from '@/lib/client/error-text'
import { hintText, stepWords } from './sso-test-words'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { startSsoTestFn, getSsoTestResultFn } from '@/lib/server/functions/sso-test'
import { SSO_TEST_POSTMESSAGE_SOURCE } from '@/lib/shared/sso-test-keys'
import { openAuthPopup, usePopupTracker } from '@/lib/client/hooks/use-auth-broadcast'
import {
  ssoTestReducer,
  initialSsoTestState,
  type WireResult,
  type SsoTestState,
} from './sso-test-state'
import { isV2Capture, type SsoTestCapture } from '@/lib/shared/sso-test-capture'

export type { SsoTestCapture }

const POLL_INTERVAL_MS = 2000
// 150 polls * 2s = 5 minutes. The stored test-session TTL is 10 minutes;
// bail well before that so we don't poll an expired session forever.
const MAX_POLLS = 150

type OnSuccess = () => void | Promise<void>

interface OpenOptions {
  /** Gate context shown in the prompt, e.g. "Test sign-in required
   *  before enabling SSO." Omit for the standalone Test button. */
  reason?: string
  /** The gate's pending action — runs after a successful test sign-in.
   *  May be async; the modal shows "Applying…" while it runs. */
  onSuccess?: OnSuccess
  /** When set, the modal stays open on the result view after onSuccess
   *  with this as a confirmation banner (e.g. "Single sign-on is now
   *  enabled."). When omitted, the modal closes after onSuccess. */
  successMessage?: string
  /** Provider registrationId — forwarded to `startSsoTestFn`. Defaults
   *  to `'sso'` for the legacy single-provider gate prompts (Enable /
   *  Require-SSO), which have no per-provider context. */
  registrationId?: string
  /** An optional next step offered on the result view once the test passes
   *  (e.g. "Enable sign-in" for a provider that is still off). Unlike
   *  `onSuccess` it is a button, not an auto-apply: the admin chooses. */
  successAction?: { label: string; run: () => void | Promise<void>; doneMessage: string }
}

export type SsoTestSuccessAction = NonNullable<OpenOptions['successAction']>

interface SsoTestSignInContextValue {
  open: (opts?: OpenOptions) => void
  /** The most recent successful test sign-in, tagged with the provider it ran
   *  against so a consumer only uses claims from a test of THAT provider. */
  lastSuccess: SsoTestCapture | null
  /** Latest usable diagnostic capture, including mapping failures. */
  lastCapture: SsoTestCapture | null
}

const SsoTestSignInContext = createContext<SsoTestSignInContextValue | null>(null)

/** Access the shared modal. Must be rendered under `<SsoTestSignInProvider>`. */
export function useSsoTestSignIn(): SsoTestSignInContextValue {
  const ctx = useContext(SsoTestSignInContext)
  if (!ctx) {
    throw new Error('useSsoTestSignIn must be used within <SsoTestSignInProvider>')
  }
  return ctx
}

export function SsoTestSignInProvider({ children }: { children: ReactNode }) {
  const intl = useIntl()
  const startTest = useServerFn(startSsoTestFn)
  const pollResult = useServerFn(getSsoTestResultFn)
  const queryClient = useQueryClient()
  const [state, dispatch] = useReducer(ssoTestReducer, initialSsoTestState)
  const [applying, setApplying] = useState(false)
  const [lastSuccess, setLastSuccess] = useState<SsoTestCapture | null>(null)
  const [lastCapture, setLastCapture] = useState<SsoTestCapture | null>(null)

  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null)
  const onSuccessRef = useRef<OnSuccess | null>(null)
  const successMessageRef = useRef<string | null>(null)
  const [successAction, setSuccessAction] = useState<SsoTestSuccessAction | null>(null)
  // Default to 'sso' for legacy gate prompts (Enable / Require-SSO) that
  // open the modal without per-provider context.
  const registrationIdRef = useRef<string>('sso')
  // Mirror "is a test actively in flight" in a ref so the popup / poll /
  // postMessage handlers read the latest value without re-attaching.
  // Gating on `=== 'testing'` (not `!== 'closed'`) is load-bearing: the
  // IdP callback popup auto-closes ~1.5s AFTER a successful sign-in, so
  // by the time `onPopupClosed` fires the phase is already 'result'.
  // Treating that as an abandoned popup would stomp the success state
  // and race the auto-apply.
  const testingRef = useRef(false)
  useEffect(() => {
    testingRef.current = state.phase === 'testing'
  }, [state.phase])

  const clearPoll = useCallback(() => {
    if (pollRef.current !== null) {
      clearInterval(pollRef.current)
      pollRef.current = null
    }
  }, [])

  const { trackPopup, clearPopup } = usePopupTracker({
    onPopupClosed: () => {
      if (!testingRef.current) return
      clearPoll()
      dispatch({
        type: 'failed',
        error: intl.formatMessage({
          id: 'admin.settings.workspace.useSsoTestSignIn.popupClosed',
          defaultMessage: 'You closed the popup before sign-in finished. Try again.',
        }),
      })
    },
  })

  const runAutoApply = useCallback(async () => {
    const cb = onSuccessRef.current
    if (!cb) return
    setApplying(true)
    try {
      await cb()
      // A gate trigger that passed `successMessage` wants the modal to
      // stay open with a confirmation banner; without one (e.g. Require
      // SSO, whose onSuccess just opens a follow-up dialog), close it.
      const msg = successMessageRef.current
      dispatch(msg ? { type: 'applied', message: msg } : { type: 'close' })
    } catch (err) {
      dispatch({
        type: 'failed',
        error:
          err instanceof Error
            ? err.message
            : intl.formatMessage({
                id: 'admin.settings.workspace.useSsoTestSignIn.applyFailed',
                defaultMessage: 'Could not apply the change.',
              }),
      })
    } finally {
      setApplying(false)
      onSuccessRef.current = null
    }
  }, [intl])

  // Shared resolution path for the postMessage and poll routes: stop the
  // trackers, record the result, and kick off the gate's auto-apply.
  const resolveTest = useCallback(
    (result: WireResult, identityMatched: boolean | undefined) => {
      clearPoll()
      clearPopup()
      dispatch({ type: 'resolved', result, identityMatched })
      // The server stamped lastSuccessfulTestAt / lastTestCapture on the row;
      // the Connection summary reads those, so refetch rather than show the
      // previous test's time next to this one's result.
      void queryClient.invalidateQueries({ queryKey: ['settings', 'identityProviders'] })
      const capture = 'capture' in result ? result.capture : undefined
      if (capture) {
        setLastCapture(capture)
        if (!isV2Capture(capture) || capture.outcome === 'success') {
          setLastSuccess(capture)
        }
      } else if (result.ok) {
        setLastSuccess({
          registrationId: registrationIdRef.current,
          capturedAt: new Date().toISOString(),
          identity: result.identity ?? {
            id: result.claims.sub,
            email: result.claims.email,
            name: result.claims.name,
            sources: {},
          },
          claims: result.allClaims ?? {},
        })
      }
      if (result.ok) {
        void runAutoApply()
      }
    },
    [clearPoll, clearPopup, runAutoApply, queryClient]
  )

  // postMessage listener — origin + source checks keep stray messages
  // (extensions, other tabs, the IdP itself) from ending the test early.
  useEffect(() => {
    function onMessage(e: MessageEvent) {
      if (!testingRef.current) return
      if (e.origin !== window.location.origin) return
      const data = e.data as {
        source?: string
        result?: WireResult
        identityMatched?: boolean
      } | null
      if (!data || typeof data !== 'object') return
      if (data.source !== SSO_TEST_POSTMESSAGE_SOURCE) return
      if (!data.result) return
      resolveTest(data.result, data.identityMatched)
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [resolveTest])

  useEffect(() => () => clearPoll(), [clearPoll])

  const handleClose = useCallback(() => {
    clearPoll()
    clearPopup()
    onSuccessRef.current = null
    successMessageRef.current = null
    setSuccessAction(null)
    dispatch({ type: 'close' })
  }, [clearPoll, clearPopup])

  const open = useCallback((opts?: OpenOptions) => {
    onSuccessRef.current = opts?.onSuccess ?? null
    successMessageRef.current = opts?.successMessage ?? null
    registrationIdRef.current = opts?.registrationId ?? 'sso'
    setSuccessAction(opts?.successAction ?? null)
    dispatch({ type: 'open', reason: opts?.reason })
  }, [])

  const runSuccessAction = useCallback(async () => {
    if (!successAction) return
    setApplying(true)
    try {
      await successAction.run()
      dispatch({ type: 'applied', message: successAction.doneMessage })
    } catch (err) {
      dispatch({
        type: 'failed',
        error:
          err instanceof Error
            ? err.message
            : intl.formatMessage({
                id: 'admin.settings.workspace.useSsoTestSignIn.applyFailed',
                defaultMessage: 'Could not apply the change.',
              }),
      })
    } finally {
      setApplying(false)
    }
  }, [successAction, intl])

  const handleStart = useCallback(async () => {
    dispatch({ type: 'start' })
    let r: Awaited<ReturnType<typeof startTest>>
    try {
      r = await startTest({ data: { registrationId: registrationIdRef.current } })
    } catch (err) {
      dispatch({
        type: 'failed',
        error: errorText(
          err,
          intl.formatMessage({
            id: 'admin.settings.workspace.useSsoTestSignIn.startFailed',
            defaultMessage: "Couldn't start the test.",
          })
        ),
      })
      return
    }
    if ('error' in r) {
      dispatch({ type: 'failed', error: friendlyStartError(intl, r.error) })
      return
    }
    const popup = openAuthPopup(r.authorizeUrl)
    if (!popup) {
      dispatch({
        type: 'failed',
        error: intl.formatMessage({
          id: 'admin.settings.workspace.useSsoTestSignIn.popupBlocked',
          defaultMessage: 'Your browser blocked the popup. Allow popups and try again.',
        }),
      })
      return
    }
    trackPopup(popup)
    clearPoll()
    let pollCount = 0
    pollRef.current = setInterval(async () => {
      pollCount += 1
      if (pollCount > MAX_POLLS) {
        clearPoll()
        clearPopup()
        dispatch({
          type: 'failed',
          error: intl.formatMessage({
            id: 'admin.settings.workspace.useSsoTestSignIn.timedOut',
            defaultMessage:
              "Sign-in didn't finish in time. Try again, or check your IdP's redirect URI.",
          }),
        })
        return
      }
      try {
        const diag = await pollResult({ data: { testId: r.testId } })
        if (diag && diag.result) {
          // The postMessage path may have already resolved this test.
          if (!testingRef.current) {
            clearPoll()
            clearPopup()
            return
          }
          resolveTest(diag.result, diag.identityMatched)
        }
      } catch {
        // Transient poll error — the popup may still postMessage.
      }
    }, POLL_INTERVAL_MS)
  }, [startTest, pollResult, trackPopup, clearPoll, clearPopup, resolveTest, intl])

  return (
    <SsoTestSignInContext.Provider value={{ open, lastSuccess, lastCapture }}>
      {children}
      <SsoTestSignInModal
        state={state}
        applying={applying}
        successAction={successAction}
        onSuccessAction={() => void runSuccessAction()}
        onStart={handleStart}
        onClose={handleClose}
      />
    </SsoTestSignInContext.Provider>
  )
}

function SsoTestSignInModal({
  state,
  applying,
  successAction,
  onSuccessAction,
  onStart,
  onClose,
}: {
  state: ReturnType<typeof ssoTestReducer>
  applying: boolean
  successAction: SsoTestSuccessAction | null
  onSuccessAction: () => void
  onStart: () => void
  onClose: () => void
}) {
  const intl = useIntl()
  const { phase, reason, result, error, identityMatched, appliedMessage } = state
  return (
    <Dialog
      open={phase !== 'closed'}
      onOpenChange={(o) => {
        // Block close while a test is in flight or auto-apply is running
        // — a half-applied gate action would be confusing.
        if (!o && (phase === 'testing' || applying)) return
        if (!o) onClose()
      }}
    >
      <DialogContent className="flex max-h-[calc(100dvh-2rem)] flex-col gap-0 p-0 sm:max-w-lg">
        <DialogHeader className="shrink-0 px-6 pt-6 pb-2">
          <DialogTitle>
            <FormattedMessage
              id="admin.settings.workspace.useSsoTestSignIn.testSignIn"
              defaultMessage="Test sign-in"
            />
          </DialogTitle>
          <DialogDescription>{describeModalState(intl, state, applying)}</DialogDescription>
        </DialogHeader>
        <div className="flex-1 overflow-y-auto px-6 pb-2">
          <ModalBody
            phase={phase}
            reason={reason}
            result={result}
            error={error}
            identityMatched={identityMatched}
            appliedMessage={appliedMessage}
          />
        </div>
        <DialogFooter className="shrink-0 px-6 pt-2 pb-6">
          <ModalFooter
            phase={phase}
            applying={applying}
            hasResultOrError={!!(result || error)}
            applied={appliedMessage !== null}
            successAction={result?.ok && appliedMessage === null ? successAction : null}
            onSuccessAction={onSuccessAction}
            onStart={onStart}
            onClose={onClose}
          />
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function ModalBody({
  phase,
  reason,
  result,
  error,
  identityMatched,
  appliedMessage,
}: {
  phase: SsoTestState['phase']
  reason: string | null
  result: WireResult | null
  error: string | null
  identityMatched: boolean | undefined
  appliedMessage: string | null
}) {
  if (phase === 'prompt') return <PromptState reason={reason} />
  if (phase === 'testing') return <WaitingState />
  // 'result' phase: an error, or a diagnostic — plus an optional banner
  // confirming the gate action the test unblocked.
  if (error) {
    return (
      <Alert variant="destructive">
        <ExclamationTriangleIcon className="h-4 w-4" />
        <AlertDescription>{error}</AlertDescription>
      </Alert>
    )
  }
  if (!result) return null
  return (
    <div className="space-y-3">
      {appliedMessage ? (
        <div className="flex items-center gap-2 rounded-md border border-success/30 bg-success/10 p-2.5 text-sm font-medium text-success">
          <CheckCircleIcon className="h-4 w-4 shrink-0" />
          {appliedMessage}
        </div>
      ) : null}
      <TestResultPanel result={result} identityMatched={identityMatched} />
    </div>
  )
}

function ModalFooter({
  phase,
  applying,
  hasResultOrError,
  applied,
  successAction,
  onSuccessAction,
  onStart,
  onClose,
}: {
  phase: SsoTestState['phase']
  applying: boolean
  hasResultOrError: boolean
  /** A gate action was applied — the test passed AND its action ran, so
   *  there's nothing left to retry. Close is the only move. */
  applied: boolean
  /** Offered only on a passing result that has not yet been acted on. */
  successAction: SsoTestSuccessAction | null
  onSuccessAction: () => void
  onStart: () => void
  onClose: () => void
}) {
  const intl = useIntl()
  if (phase === 'prompt') {
    return (
      <>
        <Button variant="outline" size="sm" onClick={onClose}>
          <FormattedMessage
            id="admin.settings.workspace.useSsoTestSignIn.cancel"
            defaultMessage="Cancel"
          />
        </Button>
        <Button size="sm" onClick={onStart}>
          <FormattedMessage
            id="admin.settings.workspace.useSsoTestSignIn.startTestSignIn"
            defaultMessage="Start test sign-in"
          />
        </Button>
      </>
    )
  }
  if (phase === 'testing') {
    return (
      <Button variant="outline" size="sm" onClick={onClose}>
        <FormattedMessage
          id="admin.settings.workspace.useSsoTestSignIn.cancel2"
          defaultMessage="Cancel"
        />
      </Button>
    )
  }
  return (
    <>
      <Button variant="outline" size="sm" onClick={onClose} disabled={applying}>
        <FormattedMessage
          id="admin.settings.workspace.useSsoTestSignIn.close"
          defaultMessage="Close"
        />
      </Button>
      {hasResultOrError && !applying && !applied && (
        <Button size="sm" variant={successAction ? 'outline' : 'default'} onClick={onStart}>
          <FormattedMessage
            id="admin.settings.workspace.useSsoTestSignIn.tryAgain"
            defaultMessage="Try again"
          />
        </Button>
      )}
      {successAction && !applied && (
        <Button size="sm" onClick={onSuccessAction} disabled={applying}>
          {applying
            ? intl.formatMessage({
                id: 'admin.settings.workspace.useSsoTestSignIn.applying',
                defaultMessage: 'Applying…',
              })
            : successAction.label}
        </Button>
      )}
    </>
  )
}

function PromptState({ reason }: { reason: string | null }) {
  return (
    <div className="space-y-3 py-2">
      {reason ? (
        <Alert>
          <ExclamationTriangleIcon className="h-4 w-4" />
          <AlertDescription>{reason}</AlertDescription>
        </Alert>
      ) : null}
      <p className="text-sm text-muted-foreground">
        <FormattedMessage
          id="admin.settings.workspace.useSsoTestSignIn.popup"
          defaultMessage="We'll open your IdP in a popup. Nothing changes until the test passes."
        />
      </p>
    </div>
  )
}

function WaitingState() {
  return (
    <div className="flex flex-col items-center gap-3 py-10 text-center">
      <ArrowPathIcon className="h-6 w-6 animate-spin text-muted-foreground" />
      <div className="space-y-1">
        <p className="text-sm font-medium">
          <FormattedMessage
            id="admin.settings.workspace.useSsoTestSignIn.waitingForSignIn"
            defaultMessage="Waiting for sign-in"
          />
        </p>
        <p className="text-xs text-muted-foreground">
          <FormattedMessage
            id="admin.settings.workspace.useSsoTestSignIn.finishSigningInIn"
            defaultMessage="Finish signing in in the popup."
          />
        </p>
      </div>
    </div>
  )
}

/** Modal description copy for the current phase. */
function describeModalState(
  intl: IntlShape,
  state: ReturnType<typeof ssoTestReducer>,
  applying: boolean
): string {
  if (applying)
    return intl.formatMessage({
      id: 'admin.settings.workspace.useSsoTestSignIn.applyingWorks',
      defaultMessage: 'Sign-in works. Applying…',
    })
  if (state.phase === 'prompt') {
    return state.reason
      ? intl.formatMessage({
          id: 'admin.settings.workspace.useSsoTestSignIn.verifyFirst',
          defaultMessage: 'Verify your SSO connection first.',
        })
      : intl.formatMessage({
          id: 'admin.settings.workspace.useSsoTestSignIn.checkWorks',
          defaultMessage: 'Check that your SSO connection works.',
        })
  }
  if (state.phase === 'testing')
    return intl.formatMessage({
      id: 'admin.settings.workspace.useSsoTestSignIn.finishInPopup',
      defaultMessage: 'Finish signing in in the popup.',
    })
  if (state.result) {
    return state.result.ok
      ? intl.formatMessage({
          id: 'admin.settings.workspace.useSsoTestSignIn.works',
          defaultMessage: 'Your SSO connection works.',
        })
      : intl.formatMessage({
          id: 'admin.settings.workspace.useSsoTestSignIn.didNotComplete',
          defaultMessage: "Sign-in didn't complete.",
        })
  }
  if (state.error)
    return intl.formatMessage({
      id: 'admin.settings.workspace.useSsoTestSignIn.failed',
      defaultMessage: 'Sign-in failed.',
    })
  return intl.formatMessage({
    id: 'admin.settings.workspace.useSsoTestSignIn.checkWorks',
    defaultMessage: 'Check that your SSO connection works.',
  })
}

function friendlyStartError(intl: IntlShape, error: string): string {
  switch (error) {
    case 'sso-not-configured':
      return intl.formatMessage({
        id: 'admin.settings.workspace.useSsoTestSignIn.notConfigured',
        defaultMessage: 'Add your discovery URL and client ID first.',
      })
    case 'no-secret':
      return intl.formatMessage({
        id: 'admin.settings.workspace.useSsoTestSignIn.noSecret',
        defaultMessage: 'Add your client secret first.',
      })
    case 'discovery-unreachable':
      return intl.formatMessage({
        id: 'admin.settings.workspace.useSsoTestSignIn.unreachable',
        defaultMessage: "We couldn't reach your IdP. Check that your discovery URL is correct.",
      })
    default:
      return error
  }
}

const STAGE_LABELS: Record<string, MessageDescriptor> = {
  'state-validation': {
    id: 'admin.settings.workspace.useSsoTestSignIn.stageState',
    defaultMessage: 'State validation',
  },
  'idp-authorize': {
    id: 'admin.settings.workspace.useSsoTestSignIn.stageAuthorize',
    defaultMessage: 'IdP authorize',
  },
  'discovery-fetch': {
    id: 'admin.settings.workspace.useSsoTestSignIn.stageDiscovery',
    defaultMessage: 'Discovery fetch',
  },
  'token-exchange': {
    id: 'admin.settings.workspace.useSsoTestSignIn.stageToken',
    defaultMessage: 'Token exchange',
  },
  'id-token-decode': {
    id: 'admin.settings.workspace.useSsoTestSignIn.stageDecode',
    defaultMessage: 'ID token decode',
  },
  'signature-verify': {
    id: 'admin.settings.workspace.useSsoTestSignIn.stageSignature',
    defaultMessage: 'Signature verify',
  },
  'claim-check': {
    id: 'admin.settings.workspace.useSsoTestSignIn.stageClaims',
    defaultMessage: 'Claim check',
  },
  userinfo: {
    id: 'admin.settings.workspace.useSsoTestSignIn.stageUserinfo',
    defaultMessage: 'Userinfo',
  },
}

function StepText({ step }: { step: WireResult['steps'][number] }) {
  const intl = useIntl()
  const { label, detail } = stepWords(intl, step)
  return (
    <span className={step.severity === 'info' ? 'text-muted-foreground' : undefined}>
      {detail ? (
        <FormattedMessage
          id="admin.settings.workspace.ssoTestWords.stepWithDetail"
          defaultMessage="<b>{label}</b>: {detail}"
          values={{ label, detail, b: (chunks) => <span className="font-medium">{chunks}</span> }}
        />
      ) : (
        <span className="font-medium">{label}</span>
      )}
    </span>
  )
}

function StepList({ steps }: { steps: WireResult['steps'] }) {
  if (steps.length === 0) return null
  return (
    <ul className="space-y-1 text-xs">
      {steps.map((s, i) => (
        <li key={i} className="flex items-start gap-2">
          {s.severity === 'info' ? (
            <MinusCircleIcon className="h-3.5 w-3.5 text-muted-foreground mt-0.5 shrink-0" />
          ) : s.ok ? (
            <CheckCircleIcon className="h-3.5 w-3.5 text-success mt-0.5 shrink-0" />
          ) : (
            <ExclamationTriangleIcon className="h-3.5 w-3.5 text-destructive mt-0.5 shrink-0" />
          )}
          <StepText step={s} />
        </li>
      ))}
    </ul>
  )
}

function TestResultPanel({
  result,
  identityMatched,
}: {
  result: WireResult
  identityMatched: boolean | undefined
}) {
  const intl = useIntl()
  if (result.ok) {
    return (
      <div className="rounded-md border border-success/30 bg-success/5 p-3 space-y-2">
        <div className="flex items-center gap-2 text-sm font-medium text-success">
          <CheckCircleIcon className="h-4 w-4" />
          <FormattedMessage
            id="admin.settings.workspace.useSsoTestSignIn.signInWorks"
            defaultMessage="Sign-in works"
          />
        </div>
        <StepList steps={result.steps} />
        {/* Identity is informational only — it doesn't gate anything.
         *  Flag a mismatch so the admin notices if they tested as the
         *  wrong account, but the SSO connection itself is verified. */}
        {identityMatched === false && result.claims.email ? (
          <div className="rounded border border-muted bg-muted/30 p-2 text-xs text-muted-foreground">
            <FormattedMessage
              id="admin.settings.workspace.useSsoTestSignIn.testedAs"
              defaultMessage={
                'Tested as {email}, a different account than yours. The connection still works.'
              }
              values={{ email: result.claims.email }}
            />
          </div>
        ) : null}
        <ClaimList
          claims={result.allClaims ?? result.claims}
          tokenInfo={result.tokenInfo}
          bound={{
            sub: result.claims.sub,
            email: result.claims.email,
            name: result.claims.name,
          }}
        />
      </div>
    )
  }
  return (
    <div className="rounded-md border border-destructive/30 bg-destructive/5 p-3 space-y-2">
      <div className="flex items-center gap-2 text-sm font-medium text-destructive">
        <ExclamationTriangleIcon className="h-4 w-4" />
        <FormattedMessage
          id="admin.settings.workspace.useSsoTestSignIn.stoppedAt"
          defaultMessage={'Stopped at: {stage}'}
          values={{
            stage: STAGE_LABELS[result.stage]
              ? intl.formatMessage(STAGE_LABELS[result.stage]!)
              : result.stage,
          }}
        />
        {result.errorCode && (
          <code className="ms-1 text-[11px] text-muted-foreground">({result.errorCode})</code>
        )}
      </div>
      <p className="text-xs text-muted-foreground">{hintText(intl, result)}</p>
      <StepList steps={result.steps} />
    </div>
  )
}

/**
 * The claims the IdP actually returned, rendered rather than dumped as JSON.
 *
 * The values an admin needs when a provider will not resolve are which claims
 * arrived and which one became the account identity — both of which a raw blob
 * makes them hunt for. Claims already bound to an identity field are marked, so
 * "no email anywhere" and "an email under a name we did not look for" stop
 * looking alike.
 *
 * Click-to-bind belongs here too, but it needs somewhere to persist the choice;
 * until the per-provider claim mapping lands this is read-only.
 */
function ClaimList({
  claims,
  tokenInfo,
  bound,
}: {
  claims: Record<string, unknown>
  tokenInfo: Record<string, unknown>
  bound: { sub?: string; email?: string; name?: string }
}) {
  const intl = useIntl()
  const boundFor = (key: string, value: unknown): string | null => {
    if (key === 'sub' || value === bound.sub)
      return intl.formatMessage({
        id: 'admin.settings.workspace.useSsoTestSignIn.accountId',
        defaultMessage: 'Account ID',
      })
    if (bound.email !== undefined && value === bound.email)
      return intl.formatMessage({
        id: 'admin.settings.workspace.useSsoTestSignIn.email',
        defaultMessage: 'Email',
      })
    if (bound.name !== undefined && value === bound.name)
      return intl.formatMessage({
        id: 'admin.settings.workspace.useSsoTestSignIn.name',
        defaultMessage: 'Name',
      })
    return null
  }

  const entries = Object.entries(claims)

  return (
    <details className="text-xs">
      <summary className="cursor-pointer text-muted-foreground hover:text-foreground">
        <FormattedMessage
          id="admin.settings.workspace.useSsoTestSignIn.showClaims"
          defaultMessage={
            'Show the {count, plural, one {# claim} other {# claims}} your IdP returned'
          }
          values={{ count: entries.length }}
        />
      </summary>
      <div className="mt-2 space-y-1">
        {entries.map(([key, value]) => {
          const role = boundFor(key, value)
          return (
            <div
              key={key}
              className="flex items-center gap-2 rounded border border-border/50 bg-muted/20 px-2 py-1 font-mono text-[11px]"
            >
              <span className="min-w-32 shrink-0 text-foreground">{key}</span>
              <span className="flex-1 truncate text-muted-foreground">
                {typeof value === 'object' ? JSON.stringify(value) : String(value)}
              </span>
              {role && (
                <Badge variant="outline" size="sm" className="shrink-0">
                  {role}
                </Badge>
              )}
            </div>
          )
        })}
        <pre className="mt-2 overflow-auto rounded bg-muted/30 p-2 font-mono text-[11px]">
          {JSON.stringify(tokenInfo, null, 2)}
        </pre>
      </div>
    </details>
  )
}
