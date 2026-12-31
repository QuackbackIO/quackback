import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createId } from '@quackback/ids'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import { settings, eq } from '@/lib/server/db'
import { PERMISSIONS as P } from '@/lib/shared/permissions'
import { requestAs } from './route-fixture'
import { personalContext } from './personal-context'
import { assertImportAccess } from '../review-access'
import type { ApiAuthContext } from '../auth'
import { Route as me } from '@/routes/api/v1/me'
import { Route as workflows } from '@/routes/api/v1/workflows/index'
import { Route as forwarding } from '@/routes/api/v1/settings/email/forwarding'

vi.mock('@/lib/server/db', async (original) => ({
  ...(await original<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))

const fixture = await createDbTestFixture()
const id = createId('workspace')
async function identify(auth: ApiAuthContext) {
  const res = await requestAs(me, auth, { path: 'me' })
  expect(res.status).toBe(200)
  const { data } = await res.json()
  expect(data).toMatchObject({
    workspaceId: id,
    workspaceName: 'Example',
    keyKind: auth.apiKey.kind,
    principalId: auth.principalId,
    scopePrincipalId: auth.scopePrincipalId ?? null,
  })
  return data
}

describe.skipIf(!fixture.available)('capabilities against the selected workspace', () => {
  beforeEach(async () => {
    await fixture.begin()
    await testDb.insert(settings).values({
      id,
      name: 'Example',
      slug: 'example',
      createdAt: new Date(),
      developerConfig: JSON.stringify({ personalApiKeysEnabled: true }),
    })
  })
  afterEach(fixture.rollback)
  afterAll(fixture.close)
  it('reflects the current workspace login policy when it changes', async () => {
    const caller = personalContext(['read:feedback'])
    expect((await identify(caller)).deployment).toMatchObject({
      hosting: 'self-hosted',
      browserLogin: true,
    })
    await testDb
      .update(settings)
      .set({ developerConfig: JSON.stringify({ personalApiKeysEnabled: false }) })
      .where(eq(settings.id, id))
    expect((await identify(caller)).deployment.browserLogin).toBe(false)
  })
  it('agrees with the import permission checks for each combination of article and post access', async () => {
    const posts = [P.POST_VIEW_PRIVATE, P.POST_CREATE, P.POST_SET_AUTHOR] as const
    for (const caller of [
      personalContext(
        ['write:settings', 'write:article', 'write:feedback'],
        P.SETTINGS_MANAGE,
        P.HELP_CENTER_MANAGE,
        ...posts
      ),
      personalContext(
        ['write:settings', 'write:article'],
        P.SETTINGS_MANAGE,
        P.HELP_CENTER_MANAGE,
        ...posts
      ),
      personalContext(
        ['write:settings', 'write:feedback'],
        P.SETTINGS_MANAGE,
        P.HELP_CENTER_MANAGE,
        ...posts
      ),
      personalContext(
        ['read:settings', 'write:article', 'write:feedback'],
        P.SETTINGS_MANAGE,
        P.HELP_CENTER_MANAGE,
        ...posts
      ),
      personalContext(
        ['write:settings', 'write:article', 'write:feedback'],
        P.SETTINGS_MANAGE,
        P.POST_CREATE
      ),
    ]) {
      const { capabilities } = await identify(caller)
      for (const [kind, allowed] of [
        ['article', capabilities.importDrafts],
        ['post', capabilities.importPosts],
      ] as const) {
        const check = () => assertImportAccess(caller, kind)
        if (allowed) expect(check).not.toThrow()
        else expect(check).toThrowError(expect.objectContaining({ statusCode: 403 }))
      }
      expect(capabilities.importWebsite).toBe(capabilities.importDrafts)
    }
  })
  it('matches the workflow and forwarding handlers for workspace, legacy and personal keys', async () => {
    const permissions = [P.WORKFLOW_MANAGE, P.CHANNEL_ACCOUNT_MANAGE] as const
    const workspace: ApiAuthContext = personalContext(
      ['write:chat', 'write:settings'],
      ...permissions
    )
    workspace.apiKey = { ...workspace.apiKey, kind: 'workspace' }
    workspace.scopePrincipalId = undefined
    const legacy: ApiAuthContext = { ...workspace, apiKey: { ...workspace.apiKey, scopes: null } }
    for (const [caller, workflow, addresses] of [
      [workspace, true, false],
      [legacy, true, false],
      [personalContext(['write:chat', 'write:access'], ...permissions), false, true],
      [personalContext(['write:settings', 'write:access'], ...permissions), false, false],
      [
        personalContext(['write:chat', 'write:settings', 'write:access'], ...permissions),
        true,
        true,
      ],
    ] as const) {
      const { capabilities } = await identify(caller)
      expect(capabilities).toMatchObject({
        workflowRevisions: workflow,
        inboundAddresses: addresses,
      })
      // A permitted request reaches input validation. No valid change is submitted.
      const body = { unexpected: true }
      expect(
        (await requestAs(workflows, caller, { path: 'workflows/', method: 'POST', body })).status
      ).toBe(workflow ? 400 : 403)
      expect(
        (
          await requestAs(forwarding, caller, {
            path: 'settings/email/forwarding',
            method: 'PUT',
            body,
          })
        ).status
      ).toBe(addresses ? 400 : 403)
    }
  })
})
