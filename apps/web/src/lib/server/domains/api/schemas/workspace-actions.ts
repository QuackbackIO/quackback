import { resource } from './resource'
import { cursorListErrors } from './errors'
import { instructionEmail, importRunPage } from '../workspace-actions-contract'
import { z } from 'zod'
import { TypeIdSchema as id } from '../openapi'
const s = z.string(),
  n = s.nullable(),
  b = z.boolean(),
  count = z.number().int()
const overview = z.object({
  id,
  name: s,
  slug: s,
  baseUrl: s,
  cloud: b,
  modules: z.record(s, b),
  install: z
    .object({ email: b, storage: b, address: z.object({ ok: b, baseUrl: s, visitedOrigin: n }) })
    .nullable(),
})
const run = z.object({
  id,
  source: s,
  status: s,
  createdAt: s,
  finishedAt: n,
  reviewed: b,
  mine: b,
  totals: z
    .object({ rows: count, created: count, updated: count, skipped: count, errors: count })
    .nullable(),
})

resource('/workspace', 'Workspace', {
  get: {
    summary: 'Check the workspace name, enabled modules and installation',
    description: 'Self-hosted installations include email, storage and address checks.',
    data: overview,
  },
})
resource('/workspace/owned', 'Workspace', {
  get: {
    summary: 'List other Cloud workspaces belonging to this verified owner',
    description:
      'Sign in separately on each workspace. Sign-in links are issued only in an authenticated dashboard.',
    data: z.array(z.object({ instanceId: s, displayName: s, origin: n })),
  },
})
resource('/widget/snippet', 'Widget', {
  get: {
    summary: 'Get the public messenger snippet without enabling it',
    data: z.object({ enabled: b, snippet: s, instructions: s }),
  },
})
resource('/widget/instructions', 'Widget', {
  post: {
    summary: 'Enable Messenger and email installation instructions as yourself',
    description:
      'Requires Support inbox to be on and a verified sender. This enables Messenger and sends the public snippet to the supplied address. No private key is sent.',
    body: instructionEmail,
    data: z.object({ sent: b }),
  },
})
resource('/imports/runs', 'Imports', {
  get: {
    summary: 'List import results without filenames, payloads or rejected rows',
    description:
      'Shows imports by this credential by default. Workspace history requires an admin with read:access and audit.view. For your own reviewed runs, use import status and import verify.',
    query: importRunPage,
    errors: cursorListErrors,
    data: z.array(run),
  },
})
