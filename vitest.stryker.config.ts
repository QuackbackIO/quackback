import { defineConfig } from 'vitest/config'
import rootConfig from './vitest.config'

// The tests a mutation run executes (see stryker.config.json). Each one is a
// fast unit test that needs no database, so a mutant is judged in seconds and
// the run needs no services. The list replaces the root include; a file added
// to `mutate` needs its unit tests added here.
const include = [
  'apps/web/src/lib/server/policy/__tests__/authorize.test.ts',
  'apps/web/src/lib/server/policy/__tests__/access.test.ts',
  'apps/web/src/lib/server/policy/__tests__/segment-gate.test.ts',
  'apps/web/src/lib/server/domains/channel-accounts/__tests__/sending-identity.test.ts',
  'apps/web/src/lib/server/domains/channel-accounts/__tests__/outbound-identity.test.ts',
  'apps/web/src/lib/server/domains/channel-accounts/__tests__/outbound-identity.plan-limits.test.ts',
  'apps/web/src/lib/server/domains/conversation/__tests__/conversation-spam-filter.test.ts',
  'apps/web/src/lib/server/domains/settings/__tests__/settings-spam.test.ts',
  'apps/web/src/lib/server/domains/settings/__tests__/settings-spam-update.test.ts',
  'apps/web/src/lib/shared/__tests__/trusted-senders.test.ts',
]

export default defineConfig({
  ...rootConfig,
  test: { ...rootConfig.test, include },
})
