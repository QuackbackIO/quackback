import { blank, mixed, filters, volume, tickets, resume, rest } from './reads.mjs'
import { roles, publicdocs, disabled, german, languages, library } from './access.mjs'
import { settings, releases, profiles } from './writes.mjs'
import { imports, docs, audience, archives } from './migrations.mjs'
import { bulk, feedback, related, changes } from './batches.mjs'
import { recovery, expiry } from './recovery.mjs'
import { integration } from './integration.mjs'
import { discovery } from './discovery.mjs'
import { feedbacksources, docsources, inventories } from './sources.mjs'

export const scenarios = {
  blank,
  mixed,
  filters,
  volume,
  roles,
  publicdocs,
  tickets,
  disabled,
  german,
  languages,
  settings,
  releases,
  imports,
  docs,
  audience,
  archives,
  profiles,
  bulk,
  feedback,
  resume,
  library,
  rest,
  integration,
  recovery,
  expiry,
  feedbacksources,
  docsources,
  inventories,
  discovery,
  related,
  changes,
}
