/** Run real retention only against the disposable local recovery database. */
import { supportEnv } from '../support/env'

const { databaseUrl } = supportEnv()
const url = new URL(databaseUrl)
if (
  process.env.E2E_SUPPORT_ISOLATED !== '1' ||
  process.env.E2E_HARNESS !== '1' ||
  process.env.DATABASE_URL !== databaseUrl ||
  !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) ||
  !/(^|_)(test|e2e)(_|$)/.test(url.pathname.slice(1))
) {
  throw new Error('Retention tests require the local isolated support database')
}

const { cleanupExpiredLogs } = await import('@/lib/server/domains/ai/usage-log')
await cleanupExpiredLogs()
process.exit(0)
