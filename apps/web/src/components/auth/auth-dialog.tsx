import { lazy, Suspense, useState } from 'react'
import { FormattedMessage } from 'react-intl'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from '@/components/ui/dialog'
import { Spinner } from '@/components/shared/spinner'
import { headerForStep, type FormContext } from './auth-step-header'
import { hasDistinctSignup } from './oauth-buttons'
import { useAuthPopover } from './auth-popover-context'
import { useAuthBroadcast } from '@/lib/client/hooks/use-auth-broadcast'
import { useSignInFromAnotherTab } from './use-sign-in-from-another-tab'
import { signOut } from '@/lib/client/auth-client'
import type { OidcSignInButton } from '@/lib/shared/oidc-sign-in-button'
import { isTeamCallback } from '@/lib/shared/routing'
import { Written } from '@/components/shared/written'

// Every portal page mounts this dialog, but only a visitor who opens it needs
// the sign-in form and the steps it carries, so the form loads on first open.
const PortalAuthFormInline = lazy(() =>
  import('./portal-auth-form-inline').then((m) => ({ default: m.PortalAuthFormInline }))
)

export interface OrgAuthConfig {
  found: boolean
  oauth: Record<string, boolean | undefined>
  openSignup?: boolean
  oidcProviders?: OidcSignInButton[]
  /** All registered auth provider ids — lets the form show the email input for
   *  a routed-only IdP that renders no public button. */
  registeredAuthProviders?: string[]
  /** Workspace requires 2FA — drives inline enrollment after password sign-in. */
  twoFactorRequired?: boolean
}

interface AuthDialogProps {
  authConfig?: OrgAuthConfig | null
  workspaceName?: string
}

/** Wraps the inline auth form in a Radix dialog with a header that
 * adapts to the form's current step (e.g. flips to "Check your email"
 * after the user submits their email). */
export function AuthDialog({ authConfig, workspaceName }: AuthDialogProps) {
  const {
    isOpen,
    mode,
    callbackUrl,
    linkConflict,
    description: openerDescription,
    closeAuthPopover,
    setMode,
    onAuthSuccess,
  } = useAuthPopover()
  const [formContext, setFormContext] = useState<FormContext>({ step: 'credentials', email: '' })

  // Sign-up mode only differs from login when password auth is on and signups
  // are open. Otherwise force login mode and drop the switch link, so a
  // `?auth=signup` deep link still lands on the (identical) login form.
  const distinctSignup = hasDistinctSignup(authConfig ?? {})
  const effectiveMode = distinctSignup ? mode : 'login'

  // Listen for auth success broadcasts from popup windows
  useAuthBroadcast({
    onSuccess: onAuthSuccess,
    enabled: isOpen,
  })

  // The emailed link, opened in another tab, signs the visitor in over there;
  // notice it when they come back here instead of waiting on the code.
  useSignInFromAnotherTab(isOpen && formContext.step === 'code')

  // A teammate on the way to an admin page gets the team version of the copy.
  const team = isTeamCallback(callbackUrl)
  const workspace = workspaceName?.trim()
  const { title, description } = headerForStep(effectiveMode, formContext, {
    surface: team ? 'team' : 'dialog',
    workspaceName,
    description: openerDescription,
  })

  return (
    <Dialog
      open={isOpen}
      onOpenChange={(open) => {
        if (!open) {
          // Abandoning the dialog mid-2FA (X / backdrop / Esc) must revoke the
          // session signIn.email already created — otherwise a required-2FA user
          // who never finishes enrollment keeps a valid, un-enrolled session and
          // bypasses the policy on the next navigation. Success closes via
          // reset() programmatically, which does NOT fire onOpenChange, so this
          // only runs on a genuine abandon.
          if (
            formContext.step === 'two-factor-enroll' ||
            formContext.step === 'two-factor-challenge'
          ) {
            void signOut().catch(() => {})
          }
          // Reset context on close so the next open starts fresh
          setFormContext({ step: 'credentials', email: '' })
          closeAuthPopover()
        }
      }}
    >
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <Suspense
          fallback={
            <div className="flex justify-center py-10">
              <Spinner />
            </div>
          }
        >
          <PortalAuthFormInline
            mode={effectiveMode}
            authConfig={authConfig}
            workspaceName={workspaceName}
            callbackUrl={callbackUrl}
            linkConflict={linkConflict}
            onModeSwitch={distinctSignup ? setMode : undefined}
            onContextChange={setFormContext}
          />
        </Suspense>
        {team && effectiveMode === 'login' && formContext.step === 'credentials' ? (
          <p className="text-center text-sm text-muted-foreground">
            {workspace ? (
              <FormattedMessage
                id="portal.auth.team.notOnTeam"
                defaultMessage="Not on the team? <link>Go to the {workspace} portal</link>"
                values={{
                  workspace: <Written>{workspace}</Written>,
                  link: (chunks) => (
                    <a
                      href="/"
                      className="font-medium text-foreground underline-offset-4 hover:underline"
                    >
                      {chunks}
                    </a>
                  ),
                }}
              />
            ) : (
              <FormattedMessage
                id="portal.auth.team.notOnTeamGeneric"
                defaultMessage="Not on the team? <link>Go to the portal</link>"
                values={{
                  link: (chunks) => (
                    <a
                      href="/"
                      className="font-medium text-foreground underline-offset-4 hover:underline"
                    >
                      {chunks}
                    </a>
                  ),
                }}
              />
            )}
          </p>
        ) : null}
      </DialogContent>
    </Dialog>
  )
}
