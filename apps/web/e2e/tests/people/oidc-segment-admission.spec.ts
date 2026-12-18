/**
 * A private portal that admits a dynamic segment built on an attribute the
 * identity provider supplies. The attribute is copied from a claim at sign-in,
 * and the segment is re-evaluated for that person before the sign-in finishes,
 * so the claim decides access on the first page rather than at the next
 * scheduled evaluation.
 *
 * Based on the end-to-end spec in #1579 by @fidelix (GitHub user fidelix),
 * adapted to the attribute mapping in the identity provider's settings: no
 * environment variables, and access decided by the portal gate after sign-in.
 *
 * A private portal and an enabled identity provider change what every other
 * test sees, so this runs in the product-isolated job.
 */
import { randomBytes } from 'node:crypto'
import type { APIRequestContext } from '@playwright/test'
import { toUuid } from '@quackback/ids'
import { test, expect } from '../../support/fixtures'
import { ISOLATED, ISOLATED_SKIP } from '../../support/automation'
import { supportDb } from '../../support/db'
import { supportEnv } from '../../support/env'
import { fakeOidc } from '../../support/fake-oidc-client'
import { withSettings } from '../../support/isolated-settings'
import { clientIp } from '../../support/api-client'
import { callServerFn, personApi } from '../../support/server-fns'

type Access = { granted: boolean; reason?: string }

test(
  'a claim-mapped attribute admits a person to a private portal on their first sign-in',
  { tag: ['@isolated', '@core'] },
  async ({ playwright, marker }) => {
    test.skip(!ISOLATED, ISOLATED_SKIP)
    test.setTimeout(90_000)
    const { baseUrl } = supportEnv()
    const sql = supportDb()
    const idp = fakeOidc.tenant(marker)
    const clientSecret = `secret-${marker}`
    const registrationId = `oidc_e2e${randomBytes(6).toString('hex')}`
    const admin = await personApi(playwright, 'admin')
    const contexts: APIRequestContext[] = []
    let providerId: string | null = null
    let attributeId: string | null = null
    let segmentId: string | null = null

    /** Sign `person` in through the fake with `claims`; the session must stick. */
    async function signIn(person: string, claims: Record<string, unknown>) {
      const email = `${marker}-${person}@oidc.test`
      await fakeOidc.script(marker, {
        clientSecret,
        claims: { sub: `sub-${email}`, email, email_verified: true, name: person, ...claims },
      })
      const api = await playwright.request.newContext({
        baseURL: baseUrl,
        ignoreHTTPSErrors: true,
        // Each sign-in its own address, clear of the per-address sign-in limit.
        extraHTTPHeaders: { 'x-e2e-client-ip': clientIp() },
      })
      contexts.push(api)
      const start = await api.post('/api/auth/sign-in/social', {
        headers: { origin: baseUrl },
        data: { provider: registrationId, callbackURL: '/', disableRedirect: true },
      })
      expect(start.status(), await start.text()).toBe(200)
      const { url } = (await start.json()) as { url: string }
      const authorize = await api.get(url, { maxRedirects: 0 })
      expect(authorize.status()).toBe(302)
      const callback = await api.get(authorize.headers().location, { maxRedirects: 0 })
      expect(callback.status()).toBe(302)
      const session = await api.get('/api/auth/get-session')
      expect(await session.json()).toMatchObject({ user: { email } })
      return { api, email }
    }

    async function access(api: APIRequestContext): Promise<Access> {
      const result = await callServerFn<Access>(api, 'evaluateMyPortalAccessFn', undefined, {
        method: 'GET',
      })
      expect(result.ok, result.error).toBe(true)
      return result.data
    }

    try {
      await fakeOidc.script(marker, { clientSecret })

      const attribute = await callServerFn<{ id: string; key: string }>(
        admin,
        'createUserAttributeFn',
        { key: `beta_${randomBytes(4).toString('hex')}`, label: `Beta ${marker}`, type: 'boolean' }
      )
      expect(attribute.ok, attribute.error).toBe(true)
      attributeId = attribute.data.id
      const key = attribute.data.key

      const segment = await callServerFn<{ id: string }>(admin, 'createSegmentFn', {
        name: `Beta testers ${marker}`,
        type: 'dynamic',
        rules: {
          match: 'all',
          conditions: [
            { attribute: 'metadata_key', metadataKey: key, operator: 'eq', value: true },
          ],
        },
      })
      expect(segment.ok, segment.error).toBe(true)
      segmentId = segment.data.id

      const provider = {
        registrationId,
        label: `IdP ${marker}`.slice(0, 120),
        kind: 'other' as const,
        clientId: `client-${marker}`,
        discoveryUrl: idp.discoveryUrl,
        autoCreateUsers: true,
        autoProvisionRole: 'user',
        showButton: true,
        // Overwrite on every sign-in, and clear when the claim goes away.
        claimMapping: {
          attributes: {
            map: [{ claimPath: 'beta', attributeKey: key }],
            overrideExisting: true,
            syncOnSignIn: true,
          },
        },
      }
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
          // The first sign-in with the claim is admitted at once.
          const tester = await signIn('tester', { beta: true })
          expect(await access(tester.api)).toEqual({ granted: true, reason: 'segment' })

          // The claim turned false: the next sign-in leaves the segment.
          const revoked = await signIn('tester', { beta: false })
          expect(await access(revoked.api)).toMatchObject({ granted: false })

          // Back in, then the claim goes missing: sync clears it, and access.
          const again = await signIn('tester', { beta: true })
          expect(await access(again.api)).toEqual({ granted: true, reason: 'segment' })
          const missing = await signIn('tester', {})
          expect(await access(missing.api)).toMatchObject({ granted: false })

          // Someone without the claim is never admitted.
          const outsider = await signIn('outsider', { beta: false })
          expect(await access(outsider.api)).toMatchObject({ granted: false })

          // A membership an admin gave survives the claim turning false.
          const keeper = await signIn('keeper', { beta: true })
          expect(await access(keeper.api)).toEqual({ granted: true, reason: 'segment' })
          await sql`
            UPDATE user_segments SET added_by = 'manual'
            WHERE segment_id = ${toUuid(segmentId as `segment_${string}`)}
              AND principal_id = (
                SELECT p.id FROM principal p JOIN "user" u ON u.id = p.user_id
                WHERE u.email = ${keeper.email}
              )`
          const kept = await signIn('keeper', { beta: false })
          expect(await access(kept.api)).toEqual({ granted: true, reason: 'segment' })
        }
      )
    } finally {
      await Promise.all(contexts.map((api) => api.dispose()))
      if (providerId) {
        // A provider with accounts cannot be removed; these accounts are ours.
        await sql`DELETE FROM account WHERE provider_id = ${registrationId}`
        const removed = await callServerFn(admin, 'deleteIdentityProviderFn', { id: providerId })
        expect(removed.ok, removed.error).toBe(true)
      }
      await sql`DELETE FROM "user" WHERE email LIKE ${`${marker}-%@oidc.test`}`
      if (segmentId) await callServerFn(admin, 'deleteSegmentFn', { segmentId })
      if (attributeId) await callServerFn(admin, 'deleteUserAttributeFn', { id: attributeId })
      await admin.dispose()
    }
  }
)
