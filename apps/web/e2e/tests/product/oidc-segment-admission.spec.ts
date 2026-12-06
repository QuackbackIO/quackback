import type { APIRequestContext } from '@playwright/test'
import { toUuid } from '@quackback/ids'
import { test, expect } from '../../support/fixtures'
import { ISOLATED, ISOLATED_SKIP } from '../../support/automation'
import { supportDb } from '../../support/db'
import { OIDC_ADMISSION_FIXTURE, supportEnv } from '../../support/env'
import { fakeOidc } from '../../support/fake-oidc-client'
import { withSettings } from '../../support/isolated-settings'
import { callServerFn, personApi } from '../../support/server-fns'

test(
  'reconciles OIDC portal admission before completing sign-in',
  {
    tag: ['@isolated', '@core'],
  },
  async ({ playwright, marker }) => {
    test.skip(!ISOLATED, ISOLATED_SKIP)
    test.setTimeout(90_000)
    const { baseUrl } = supportEnv()
    const { providerId: registrationId, segmentId, claim } = OIDC_ADMISSION_FIXTURE
    const segmentUuid = toUuid(segmentId)
    const idp = fakeOidc.tenant(marker)
    const clientSecret = `secret-${marker}`
    const sql = supportDb()
    const admin = await personApi(playwright, 'admin')
    const provider = {
      registrationId,
      label: 'OIDC segment admission fixture',
      kind: 'other',
      clientId: `client-${marker}`,
      discoveryUrl: idp.discoveryUrl,
      autoCreateUsers: true,
      autoProvisionRole: 'user',
      acknowledgeAdminRules: true,
      showButton: true,
      claimMapping: {
        role: {
          claimPath: 'portal_role',
          syncOnEverySignIn: true,
          rules: ['user', 'member', 'admin'].map((role) => ({ whenContains: role, role })),
        },
      },
    }

    let providerId: string | undefined
    const contexts: APIRequestContext[] = []
    async function signIn(person: string, claims: Record<string, unknown>, admitted: boolean) {
      const email = `${marker}-${person}@oidc.test`
      await fakeOidc.script(marker, {
        clientSecret,
        claims: {
          sub: email,
          email,
          email_verified: true,
          name: person,
          portal_role: 'user',
          ...claims,
        },
      })
      const api = await playwright.request.newContext({
        baseURL: baseUrl,
        ignoreHTTPSErrors: true,
        extraHTTPHeaders: { 'x-e2e-client-ip': `192.0.2.${contexts.length + 1}` },
      })
      contexts.push(api)
      const start = await api.post('/api/auth/sign-in/social', {
        headers: { origin: baseUrl },
        data: { provider: registrationId, callbackURL: '/roadmap', disableRedirect: true },
      })
      expect(start.status(), await start.text()).toBe(200)
      const { url } = (await start.json()) as { url: string }
      const authorize = await api.get(url, { maxRedirects: 0 })
      expect(authorize.status()).toBe(302)
      const callback = await api.get(authorize.headers().location, { maxRedirects: 0 })
      expect(callback.status()).toBe(302)
      const location = new URL(callback.headers().location, baseUrl)
      const session = await api.get('/api/auth/get-session')
      if (admitted) {
        expect(location.pathname).toBe('/roadmap')
        expect(await session.json()).toMatchObject({ user: { email } })
      } else {
        expect(location.searchParams.get('error')).toBeTruthy()
        expect(await session.json()).toBeNull()
        expect(
          callback
            .headersArray()
            .filter(
              ({ name, value }) =>
                name.toLowerCase() === 'set-cookie' &&
                value.includes('session_token=') &&
                !/max-age=0/i.test(value)
            )
        ).toHaveLength(0)
      }
      return { api, email, error: location.searchParams.get('error') }
    }

    async function access(api: APIRequestContext) {
      const result = await callServerFn(api, 'evaluateMyPortalAccessFn', undefined, {
        method: 'GET',
      })
      expect(result.ok, result.error).toBe(true)
      return result.data
    }

    async function personState(email: string) {
      const [row] = await sql<{ role: string; added_by: string | null; sessions: number }[]>`
      SELECT p.role, m.added_by, (SELECT count(*)::int FROM session WHERE user_id = u.id) AS sessions
      FROM "user" u JOIN principal p ON p.user_id = u.id
      LEFT JOIN user_segments m ON m.principal_id = p.id AND m.segment_id = ${segmentUuid}
      WHERE u.email = ${email}`
      return row
    }

    try {
      await fakeOidc.script(marker, { clientSecret })
      const created = await callServerFn<{ id: string }>(admin, 'upsertIdentityProviderFn', {
        ...provider,
        enabled: false,
      })
      expect(created.ok, created.error).toBe(true)
      providerId = created.data.id
      const secret = await callServerFn(admin, 'setProviderCredentialsFn', {
        id: providerId,
        clientSecret,
      })
      expect(secret.ok, secret.error).toBe(true)
      const enabled = await callServerFn(admin, 'upsertIdentityProviderFn', {
        ...provider,
        id: providerId,
        enabled: true,
      })
      expect(enabled.ok, enabled.error).toBe(true)
      await sql`INSERT INTO segments (id, name, slug) VALUES (${segmentUuid}, 'OIDC admission', 'oidc-admission')`

      await withSettings(
        {
          portal_config: {
            'access.visibility': 'private',
            'access.allowedDomains': [],
            'access.allowedSegmentIds': [segmentId],
            'access.widgetSignIn': false,
          },
        },
        async () => {
          const customer = await signIn('customer', { [claim]: true }, true)
          expect(await personState(customer.email)).toMatchObject({ role: 'user', added_by: 'sso' })
          expect(await access(customer.api)).toMatchObject({ granted: true, reason: 'segment' })
          const visible = await callServerFn(customer.api, 'fetchPublicRoadmaps', undefined, {
            method: 'GET',
          })
          expect(visible.data).toEqual(
            expect.arrayContaining([expect.objectContaining({ slug: 'product-roadmap' })])
          )

          const denied = await signIn('operations', { [claim]: false }, false)
          expect(await access(denied.api)).toMatchObject({ granted: false })
          const direct = await callServerFn(denied.api, 'fetchPublicRoadmaps', undefined, {
            method: 'GET',
          })
          expect(direct.data).toEqual([])
          const missing = await signIn('missing', { portal_role: 'admin' }, false)
          expect(await personState(missing.email)).toMatchObject({ role: 'user', sessions: 0 })
          await signIn('malformed', { [claim]: 'true' }, false)
          await signIn('unverified', { [claim]: true, email_verified: false }, false)
          await signIn('other-org', { [claim]: false, unrelated_org_role: 'admin' }, false)

          const member = await signIn('staff', { [claim]: true, portal_role: 'member' }, true)
          expect(await personState(member.email)).toMatchObject({ role: 'member', added_by: 'sso' })
          await signIn('staff', { [claim]: true, portal_role: 'admin' }, true)
          expect(await personState(member.email)).toMatchObject({ role: 'admin', added_by: 'sso' })
          await signIn('staff', { [claim]: true }, true)
          expect(await personState(member.email)).toMatchObject({ role: 'user', added_by: 'sso' })
          const revoked = await signIn('staff', { [claim]: false }, false)
          expect(await personState(revoked.email)).toMatchObject({
            role: 'user',
            added_by: null,
            sessions: 3,
          })
          expect(await access(member.api)).toMatchObject({ granted: false })

          await sql`DELETE FROM segments WHERE id = ${segmentUuid}`
          const failed = await signIn('unwritable', { [claim]: true }, false)
          expect(failed.error).toBe('oauth_signin_error')
          expect(await personState(failed.email)).toMatchObject({ added_by: null, sessions: 0 })
        }
      )
    } finally {
      await sql`DELETE FROM "user" WHERE email LIKE ${`${marker}-%@oidc.test`}`
      if (providerId) {
        const removed = await callServerFn(admin, 'deleteIdentityProviderFn', { id: providerId })
        expect(removed.ok, removed.error).toBe(true)
      }
      await sql`DELETE FROM segments WHERE id = ${segmentUuid}`
      await Promise.all(contexts.map((api) => api.dispose()))
      await admin.dispose()
    }
  }
)
