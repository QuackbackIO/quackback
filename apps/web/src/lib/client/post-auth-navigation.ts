import { isTeamCallback } from '@/lib/shared/routing'

/** A post or comment file link: a server route, never a page. */
const FILE_LINK_CALLBACK = /^\/api\/files\/(post|comment)\//

/**
 * Navigate to a post-sign-in destination.
 *
 * Team surfaces (e.g. `/admin`) live OUTSIDE the portal shell, so they are
 * reached with a FULL navigation rather than a client-side route change:
 *   - it re-bootstraps the admin app already authenticated (no stale
 *     logged-out router context), and
 *   - it avoids the client-side route change colliding with the portal
 *     header's post-login `router.invalidate()` — both fire on the same
 *     auth-success broadcast, and tearing down `/` while navigating away from
 *     it blanks the page mid-transition.
 *
 * A file link (`/api/files/post/...` or `/api/files/comment/...`, opened from
 * an email) is a server route no page answers, so it is reached with a full
 * navigation too. No other `/api/` callback is: those keep the rules above.
 *
 * Portal-local destinations stay client-side via the provided `clientNavigate`.
 */
export function navigateAfterAuth(callbackUrl: string, clientNavigate: () => void): void {
  if (FILE_LINK_CALLBACK.test(callbackUrl)) {
    window.location.assign(callbackUrl)
  } else if (isTeamCallback(callbackUrl)) {
    // A server redirect to sign-in cannot see the deep link's hash, but the
    // browser carries it onto the sign-in page: put it back on the way out.
    const hash = window.location.hash
    window.location.assign(callbackUrl.includes('#') || !hash ? callbackUrl : callbackUrl + hash)
  } else {
    clientNavigate()
  }
}
