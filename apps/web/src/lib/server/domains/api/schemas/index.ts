/**
 * API Schema Index
 *
 * This file imports all schema modules to register their OpenAPI paths.
 * Import this file to populate the OpenAPI specification.
 */

// Common schemas (no paths)
export * from './common'

// Resource schemas (register paths on import)
import './posts'
import './posts.votes'
import './boards'
import './billing'
import './comments'
import './companies'
import './tags'
import './statuses'
import './members'
import './users'
import './roadmaps'
import './changelog'
import './changelog-translations'
import './conversations'
import './conversations-write'
import './tickets'
import './tickets-write'
import './moderation'
import './status'
import './status-downtimes'
import './status-maintenance-windows'
import './files'
import './webhooks'
import './help-center'
import './help-center-translations'
import './posts.admin'
import './segments'
import './apps'
import './workspace'
import './settings'
import './access'
import './audit'
import './keys'
import './ai-knowledge'
import './company-actions'
import './audience'
import './exports'
import './domains'
import './identity-admin'
import './developers'
import './analytics'
import './limit-options'
