/**
 * Real-Postgres proof for the admin change recorder: the row lands in
 * audit_log with its actor, and a connect that goes through saveIntegration
 * leaves an integration.connected row naming who connected it, with nothing
 * of the stored secret in it. The unit suites mock the recorder or the
 * database, so only this file shows the two meet the real schema.
 */
import { afterAll, describe, expect, it } from 'vitest'

if (!process.env.BASE_URL?.startsWith('http')) process.env.BASE_URL = 'http://localhost:3000'
process.env.SECRET_KEY ??= 'test-secret-key-with-at-least-32-characters'

import { db, sql } from '@/lib/server/db'
import { createId, toUuid, type PrincipalId, type UserId } from '@quackback/ids'
import type { AuthContext } from '@/lib/server/functions/auth-helpers'
import { recordAdminChange } from '../admin-change'
import { queryAuditEvents } from '../log'

let available = false
try {
  await db.execute(sql`select 1`)
  available = true
} catch {
  // Local/unit-only runs without Postgres skip this integration proof.
}

const userId = createId('user') as UserId
const principalId = createId('principal') as PrincipalId
const email = `admin-change-${crypto.randomUUID()}@example.com`
const SECRET = `SECRET-${crypto.randomUUID()}`
// A type no other suite connects: integrations hold one row per type.
const INTEGRATION_TYPE = `audit_proof_${crypto.randomUUID().slice(0, 8)}`

describe.skipIf(!available)('admin change audit rows against Postgres', () => {
  afterAll(async () => {
    await db.execute(sql`DELETE FROM audit_log WHERE actor_email = ${email}`)
    await db.execute(sql`DELETE FROM integrations WHERE integration_type = ${INTEGRATION_TYPE}`)
    await db.execute(
      sql`DELETE FROM principal WHERE service_metadata->>'integrationType' = ${INTEGRATION_TYPE}`
    )
    await db.execute(sql`DELETE FROM principal WHERE id = ${toUuid(principalId)}::uuid`)
    await db.execute(sql`DELETE FROM "user" WHERE id = ${toUuid(userId)}::uuid`)
  })

  it('writes a row with the acting teammate', async () => {
    await db.execute(
      sql`INSERT INTO "user" (id, name, email, email_verified, created_at, updated_at)
          VALUES (${toUuid(userId)}::uuid, 'Ada Admin', ${email}, true, now(), now())`
    )
    await db.execute(
      sql`INSERT INTO principal (id, user_id, role, type, created_at)
          VALUES (${toUuid(principalId)}::uuid, ${toUuid(userId)}::uuid, 'admin', 'user', now())`
    )
    const auth = {
      user: { id: userId, email },
      principal: { id: principalId, role: 'admin', type: 'user' },
    } as unknown as AuthContext

    await recordAdminChange(auth, {
      event: 'webhook.secret_rotated',
      target: { type: 'webhook', id: 'webhook_1' },
    })

    const rows = await queryAuditEvents({ actorEmail: email, limit: 10 })
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      eventType: 'webhook.secret_rotated',
      eventOutcome: 'success',
      actorUserId: userId,
      actorEmail: email,
      actorRole: 'admin',
      actorType: 'user',
      targetType: 'webhook',
      targetId: 'webhook_1',
    })
  })

  it('records a connect made through saveIntegration, without the stored secret', async () => {
    const { saveIntegration } = await import('@/lib/server/integrations/save')
    const webhookUrl = `https://hooks.acme.example/catch/${SECRET}`

    const first = await saveIntegration(INTEGRATION_TYPE, {
      principalId,
      accessToken: webhookUrl,
      config: { webhookUrl, channelId: webhookUrl, workspaceName: 'Acme' },
    })
    const second = await saveIntegration(INTEGRATION_TYPE, {
      principalId,
      accessToken: webhookUrl,
      config: { webhookUrl },
    })
    expect(second).toBe(first)

    const rows = (await queryAuditEvents({ actorEmail: email, limit: 10 })).filter(
      (row) => row.eventType === 'integration.connected'
    )
    expect(rows).toHaveLength(2)
    // Newest first.
    // The acting admin holds the Owner preset, recorded with each row.
    expect(rows.map((row) => row.metadata)).toEqual([
      {
        integrationType: INTEGRATION_TYPE,
        reconnected: true,
        configKeys: ['webhookUrl'],
        actorRoleName: 'Owner',
      },
      {
        integrationType: INTEGRATION_TYPE,
        reconnected: false,
        configKeys: ['channelId', 'webhookUrl', 'workspaceName'],
        actorRoleName: 'Owner',
      },
    ])
    for (const row of rows) {
      expect(row).toMatchObject({
        actorUserId: userId,
        actorRole: 'admin',
        actorType: 'user',
        targetType: 'integration',
        targetId: first,
      })
      expect(JSON.stringify(row)).not.toContain(SECRET)
    }
  })
})
