/**
 * Identity / admin-plane event declarations (WO-6a). These are NEW event types
 * that never existed in the legacy EVENT_TYPES union — they emit directly via
 * emit() from their domain services, not through the legacy dispatch* path. Those
 * declared with exposure.audit: true get their audit_log row written by emit()
 * in the same transaction as the mutation; the API key events do not (see below).
 *
 * This is the first slice of coverage for the ~30 previously-silent entity
 * families; the remaining families (boards, tags, companies, segments, teams,
 * moderation, ...) follow the same pattern in WO-6b/6c.
 */
import { decl } from './helpers'

const S = 'workspace'

// API key changes are audited by the admin server functions, which know the
// teammate who made them (api_key.* rows). The service-level events carry no
// actor in the audit row, so auditing them here would list every change twice.
export const apiKeyCreated = decl('apikey.created', 'api_key', {}, S)
export const apiKeyDeleted = decl('apikey.deleted', 'api_key', {}, S)
export const apiKeyUpdated = decl('apikey.updated', 'api_key', {}, S)
export const settingsUpdated = decl('settings.updated', 'settings', { audit: true }, S)
