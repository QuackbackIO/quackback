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
import './posts-subscribers'
import './boards'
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
import './tickets-watchers'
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
import './ai-knowledge'
