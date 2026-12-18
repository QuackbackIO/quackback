import { lazy, Suspense, useContext, useState } from 'react'
import { IntlContext, useIntl, type MessageDescriptor } from 'react-intl'
import { useRouter } from '@tanstack/react-router'
import {
  ErrorPageBrandContext,
  type WorkspaceBrand,
} from '@/components/shared/error-page-brand-context'
import { DocumentLocaleContext } from '@/components/shared/document-locale-context'
import { ENGLISH_INTL } from '@/components/ui/use-optional-intl'
import { CheckIcon, ClipboardDocumentIcon } from '@heroicons/react/24/outline'
import { Button } from '@/components/ui/button'
import { isEntitlementRefusal } from '@/lib/shared/describe-upgrade'
import { isSeatPausedError } from '@/lib/shared/billing/seat-paused'
import { isModuleLoadError } from '@/lib/shared/describe-error'
import { errorReferenceOf } from '@/lib/shared/error-reference'
import { DEFAULT_LOCALE, messageArea, normalizeLocale } from '@/lib/shared/i18n'
import { cn } from '@/lib/shared/utils'

interface ErrorPageProps {
  error: unknown
  reset?: () => void
  fullPage?: boolean
}

interface FriendlyShellProps {
  children: React.ReactNode
  fullPage?: boolean
}

type Copy = (
  message: MessageDescriptor & { defaultMessage: string },
  values?: Record<string, string>
) => string

/** The English, formatted the way a provider would format it. */
const english: Copy = (message, values) => ENGLISH_INTL.formatMessage(message, values)

// Error pages render under every route, so the module that loads their strings
// is fetched when one shows rather than shipped in the chunk every page loads
// (the notification list does the same).
const AreaMessages = lazy<typeof import('./area-messages').AreaMessages>(async () => {
  try {
    return { default: (await import('./area-messages')).AreaMessages }
  } catch {
    // A stale build can also lose this chunk. Keep the English actions usable.
    return { default: ({ fallback }) => <>{fallback}</> }
  }
})

/**
 * Words an error page in the document's language, so it matches the page
 * around it: translated on localized pages, English on the ones that stay
 * English (most of admin, whose IntlProvider still follows the browser). Its
 * strings stay out of the catalog every page seeds and load as the page shows,
 * so it reads in English until they arrive. The router's default not-found and
 * error pages can also render above every IntlProvider; with none mounted they
 * stay English rather than throwing the way `useIntl` would.
 */
export function ErrorPageCopy({ children }: { children: (copy: Copy) => React.ReactNode }) {
  const intl = useContext(IntlContext)
  const documentLocale = useContext(DocumentLocaleContext)
  if (!intl || documentLocale === DEFAULT_LOCALE) return children(english)
  // English needs nothing loaded, and a catalog loaded whole already holds the
  // strings: word the page now rather than waiting on the loader's chunk.
  if (
    normalizeLocale(intl.locale) === DEFAULT_LOCALE ||
    Object.keys(intl.messages).some((key) => messageArea(key) === 'errorPage')
  ) {
    return <PageLanguage>{children}</PageLanguage>
  }
  return (
    <Suspense fallback={children(english)}>
      <AreaMessages area="errorPage" fallback={children(english)}>
        <PageLanguage>{children}</PageLanguage>
      </AreaMessages>
    </Suspense>
  )
}

function PageLanguage({ children }: { children: (copy: Copy) => React.ReactNode }) {
  const intl = useIntl()
  return children((message, values) => intl.formatMessage(message, values))
}

function ShellMark({ name, logoUrl, headerLogoUrl }: WorkspaceBrand) {
  const logo = logoUrl ?? headerLogoUrl
  return logo ? (
    <img src={logo} alt={name} className="mx-auto mb-6 h-16 max-w-60 object-contain" />
  ) : (
    <p className="mb-6 text-xl font-semibold">{name}</p>
  )
}

export function FriendlyShell({ children, fullPage = true }: FriendlyShellProps) {
  const brand = useContext(ErrorPageBrandContext) || { name: 'Quackback', logoUrl: '/logo.png' }
  return (
    <div
      className={cn(
        'flex items-center justify-center px-4',
        fullPage ? 'min-h-screen' : 'min-h-[400px]'
      )}
    >
      <div className="w-full max-w-md text-center">
        {brand !== true && <ShellMark {...brand} />}
        {children}
      </div>
    </div>
  )
}

/**
 * Router error boundaries deliver `unknown` (and sometimes a serialized
 * `{ message }` payload rather than an Error). Read the diagnostic text
 * without requiring `instanceof Error`.
 */
export function errorMessage(error: unknown): string {
  if (typeof error === 'string') return error
  if (
    error !== null &&
    typeof error === 'object' &&
    'message' in error &&
    typeof error.message === 'string'
  ) {
    return error.message
  }
  return 'An unexpected error occurred'
}

export function toError(error: unknown): Error {
  return error instanceof Error ? error : new Error(errorMessage(error))
}

/**
 * True for the role-gate failures thrown by requireAuth / requireWorkspaceRole
 * (e.g. "Access denied: Requires [admin], got member"). These are expected
 * outcomes, not crashes, so they get a calm permission notice rather than the
 * scary generic error treatment.
 */
export function isAuthorizationError(error: unknown): boolean {
  return /access denied/i.test(errorMessage(error))
}

/**
 * True for a plan entitlement refusal that leaked into a route error
 * boundary. Those sentences are commercial outcomes, not crashes.
 */
export function isEntitlementError(error: unknown): boolean {
  return isEntitlementRefusal(errorMessage(error))
}

export function PermissionDeniedPage({ fullPage = true }: { fullPage?: boolean }) {
  // Teammates who bounce off an admin page get a path back to Home, which
  // every teammate can open (Feedback may be the page they were refused);
  // portal visitors get the public exit (for them Home would just be denied
  // again). Error boundaries can render outside router
  // context, so read the path from the window rather than a router hook.
  const isAdminArea = typeof window !== 'undefined' && window.location.pathname.startsWith('/admin')

  return (
    <FriendlyShell fullPage={fullPage}>
      <ErrorPageCopy>
        {(copy) => (
          <>
            <h1 className="text-2xl font-semibold tracking-tight">
              {copy({
                id: 'common.errorPage.denied.title',
                defaultMessage: "You don't have access",
              })}
            </h1>
            <p className="mt-2 text-sm text-muted-foreground">
              {copy({
                id: 'common.errorPage.denied.description',
                defaultMessage:
                  'Only people with the right permissions can open this page. Ask a workspace admin if you need access.',
              })}
            </p>

            <div className="mt-6 flex items-center justify-center gap-3">
              {isAdminArea ? (
                <>
                  <Button asChild>
                    <a href="/admin">
                      {copy({
                        id: 'common.errorPage.denied.backHome',
                        defaultMessage: 'Back to Home',
                      })}
                    </a>
                  </Button>
                  <Button variant="outline" asChild>
                    <a href="/">
                      {copy({
                        id: 'common.errorPage.denied.viewBoard',
                        defaultMessage: 'View public board',
                      })}
                    </a>
                  </Button>
                </>
              ) : (
                <Button variant="outline" asChild>
                  <a href="/">
                    {copy({ id: 'common.errorPage.goHome', defaultMessage: 'Go home' })}
                  </a>
                </Button>
              )}
            </div>
          </>
        )}
      </ErrorPageCopy>
    </FriendlyShell>
  )
}

const SeatPausedPage = lazy(() => import('./seat-paused-page'))
// The plan refusal page's words load when it shows, not with every page.
const EntitlementRequiredPage = lazy(() => import('./plan-refusal-page'))

// Custom route error pages need the same retry as the default boundary.
export function useRouteErrorRetry(error: unknown, reset?: () => void) {
  const router = useRouter({ warn: false })
  return async function tryAgain() {
    // Resetting the boundary alone rethrows a failed loader's stored error.
    // Invalidate just that match and let its replacement reset the boundary.
    const failed = router?.state.matches.find(
      (match) => match.status === 'error' && match.error === error
    )
    if (failed) {
      await router.invalidate({ filter: (match) => match.id === failed.id })
      return
    }

    if (router && isModuleLoadError(errorMessage(error))) {
      // A failed lazy route keeps throwing the same error until its preload runs
      // again. Retry the active chunks before resetting the error boundary.
      await Promise.allSettled(
        router.state.matches.map(({ routeId }) => router.loadRouteChunk(router.routesById[routeId]))
      )
    }
    reset?.()
  }
}

export function DefaultErrorPage({ error, reset, fullPage = true }: ErrorPageProps) {
  const tryAgain = useRouteErrorRetry(error, reset)
  if (isSeatPausedError(error)) {
    return (
      <Suspense fallback={null}>
        <SeatPausedPage fullPage={fullPage} />
      </Suspense>
    )
  }
  if (isAuthorizationError(error)) {
    return <PermissionDeniedPage fullPage={fullPage} />
  }
  if (isEntitlementError(error)) {
    return (
      <Suspense fallback={null}>
        <EntitlementRequiredPage error={error} fullPage={fullPage} />
      </Suspense>
    )
  }

  // A failure the server hid behind a plain sentence carries a reference code
  // in place of its detail. Production builds never print the raw message: it
  // can come from anywhere, including the browser's own runtime errors.
  const reference = errorReferenceOf(error)
  const missingModule = isModuleLoadError(errorMessage(error))
  const message = reference || missingModule || import.meta.env.PROD ? '' : errorMessage(error)

  return (
    <FriendlyShell fullPage={fullPage}>
      <ErrorPageCopy>
        {(copy) => (
          <>
            <h1 className="text-2xl font-semibold tracking-tight">
              {copy({ id: 'common.errorPage.error.title', defaultMessage: 'Something went wrong' })}
            </h1>
            <p className="mt-2 text-sm text-muted-foreground">
              {missingModule
                ? copy({
                    id: 'common.errorPage.reloadDescription',
                    defaultMessage: 'Reload to keep working.',
                  })
                : copy({
                    id: 'common.errorPage.error.description',
                    defaultMessage:
                      'An unexpected error occurred. Try again, or return to the home page.',
                  })}
            </p>

            {message && (
              <details className="mt-4 rounded-md border bg-muted/40 px-4 py-3 text-start">
                <summary className="cursor-pointer text-xs font-medium text-muted-foreground">
                  {copy({
                    id: 'common.errorPage.technicalDetails',
                    defaultMessage: 'Technical details',
                  })}
                </summary>
                <p className="mt-2 break-words text-sm text-muted-foreground">{message}</p>
              </details>
            )}

            <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
              {missingModule && (
                <Button onClick={() => window.location.reload()}>
                  {copy({ id: 'common.errorPage.reload', defaultMessage: 'Reload' })}
                </Button>
              )}
              {/* A fresh page recovers a stale build. A route that recreates
                  its lazy imports can also retry a temporary outage in place. */}
              {reset && (
                <Button onClick={tryAgain} variant={missingModule ? 'outline' : 'default'}>
                  {copy({ id: 'common.errorPage.tryAgain', defaultMessage: 'Try again' })}
                </Button>
              )}
              <Button variant="outline" asChild>
                <a href="/">{copy({ id: 'common.errorPage.goHome', defaultMessage: 'Go home' })}</a>
              </Button>
            </div>

            {reference && (
              <ErrorReference
                reference={reference}
                label={copy({ id: 'common.errorPage.reference', defaultMessage: 'Reference' })}
                copyLabel={copy({
                  id: 'common.errorPage.copyReference',
                  defaultMessage: 'Copy reference',
                })}
              />
            )}
          </>
        )}
      </ErrorPageCopy>
    </FriendlyShell>
  )
}

/** The code to quote to support, or to search the server logs for. */
function ErrorReference({
  reference,
  label,
  copyLabel,
}: {
  reference: string
  label: string
  copyLabel: string
}) {
  const [copied, setCopied] = useState(false)
  const copyReference = () => {
    // Clipboard access can be refused (insecure origin, embedded frame); the
    // code stays selectable on the page either way.
    void navigator.clipboard?.writeText(reference).then(
      () => setCopied(true),
      () => undefined
    )
  }
  const Icon = copied ? CheckIcon : ClipboardDocumentIcon
  return (
    <div className="mt-6 flex items-center justify-center gap-1 text-xs text-muted-foreground">
      <span>{label}</span>
      <span className="font-mono text-foreground">{reference}</span>
      <Button variant="ghost" size="icon-sm" aria-label={copyLabel} onClick={copyReference}>
        <Icon className="size-3.5" />
      </Button>
    </div>
  )
}

export function NotFoundPage() {
  return (
    <FriendlyShell>
      <ErrorPageCopy>
        {(copy) => (
          <>
            <h1 className="text-2xl font-semibold tracking-tight">
              {copy({ id: 'common.errorPage.notFound.title', defaultMessage: 'Page not found' })}
            </h1>
            <p className="mt-2 text-sm text-muted-foreground">
              {copy({
                id: 'common.errorPage.notFound.description',
                defaultMessage:
                  "The page you're looking for doesn't exist. It may have been moved or deleted, or the link may be incorrect.",
              })}
            </p>

            <div className="mt-6">
              <Button variant="outline" asChild>
                <a href="/">{copy({ id: 'common.errorPage.goHome', defaultMessage: 'Go home' })}</a>
              </Button>
            </div>
          </>
        )}
      </ErrorPageCopy>
    </FriendlyShell>
  )
}
