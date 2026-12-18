// Browser-safe better-auth client — re-exported here so client code
// does not reach into lib/server/
import { authClient } from '@/lib/server/auth/client'
import { expireRouteContext } from './route-context-memo'
import { signedOut } from './sign-out-result'

export { authClient, hasSession } from '@/lib/server/auth/client'

/** A refused request leaves both the app and the embedded widget signed in. */
export const signOut: typeof authClient.signOut = async (...args) => {
  const result = await authClient.signOut(...args)
  if (signedOut(result) && typeof window !== 'undefined') {
    try {
      window.Quackback?.('logout')
    } catch {
      // A broken embed cannot undo the server's completed sign-out.
      console.warn('Could not sign out the embedded widget')
    }
  }
  return result
}

// Better Auth flips this signal after every call that changes the session
// (sign-in, sign-out, a second factor, a profile update). The route context
// navigations reuse carries the session, so it must not outlive one, even
// where the caller does not go on to invalidate the router.
if (typeof window !== 'undefined') {
  authClient.$store.atoms.$sessionSignal?.listen(() => expireRouteContext())
}
