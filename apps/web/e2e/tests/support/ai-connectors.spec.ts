import { randomBytes } from 'node:crypto'
import { fromUuid } from '@quackback/ids'
import { test, expect } from '../../support/fixtures'
import { supportDb } from '../../support/db'
import { personStatePath } from '../../support/people'
import { startMcpServer } from '../../support/stand-ins/fake-mcp'

test(
  'MCP-01 declining access returns the admin to the connector with the reason',
  { tag: '@core' },
  async ({ browser, people, marker }) => {
    const sql = supportDb()
    const name = `Parcel ${marker}`
    const slug = marker.replace(/[^a-z0-9]/g, '').slice(-20)
    const attempt = randomBytes(24).toString('hex')
    const server = await startMcpServer()
    const context = await browser.newContext({
      storageState: personStatePath('admin'),
      ignoreHTTPSErrors: true,
    })
    try {
      // The connector guard does not allow local discovery. Start from a
      // pending connector and use the real provider to prepare the sign-in.
      const [row] = await sql<{ id: string }[]>`
        INSERT INTO connectors (id, name, slug, url, auth_mode, status, last_error)
        VALUES (gen_random_uuid(), ${name}, ${slug}, ${server.url}, 'oauth', 'error', 'Authorization required')
        RETURNING id`
      const id = fromUuid('connector', row.id)
      const admin = await context.newPage()
      const authorization = await server.signIn(id, people.people.admin.principalId, attempt)
      await admin.goto(authorization)
      const [result] = await Promise.all([
        admin.waitForResponse((res) => new URL(res.url()).pathname === '/oauth/connector/callback'),
        admin.getByRole('button', { name: 'Decline' }).click(),
      ])
      expect(result.status()).toBe(302)
      const path = `/admin/settings/ai/actions/${id}`
      expect(result.headers().location).toContain(`${path}?oauth=error&reason=oauth_denied`)
      await expect(
        admin.getByText(`The connection was declined on ${name}. Connect again to allow access.`, {
          exact: true,
        })
      ).toBeVisible()
      await expect(admin).toHaveURL(path)
      expect(await sql`SELECT status, tools FROM connectors WHERE id = ${row.id}`).toEqual([
        { status: 'error', tools: [] },
      ])
    } finally {
      await context.close()
      await server.close()
      await sql`DELETE FROM kv_store WHERE key IN (${'connector:consent:' + attempt}, ${'connector:consent:used:' + attempt})`
      await sql`DELETE FROM connectors WHERE name = ${name} AND url = ${server.url}`
    }
  }
)
