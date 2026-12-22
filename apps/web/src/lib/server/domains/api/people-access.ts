import { apiKeyHolds, type ApiAuthContext } from './auth'

// Viewing the directory requires read:feedback. A teammate may be able to
// moderate comments while a read-only key cannot. Resolve each grant before
// calculating counts, sorting or building activity previews.
export function directoryPermissionsForKey(auth: ApiAuthContext) {
  return new Set([...auth.permissions].filter((permission) => apiKeyHolds(auth, permission)))
}
