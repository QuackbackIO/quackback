import { defineConfig, devices } from '@playwright/test'
import support, { standIns } from './playwright.support.config'
import { supportEnv } from './e2e/support/env'

// Use the support suite's reversible settings baseline in this single-worker
// project. RecoveryApp checks the database and port before applying it.
process.env.E2E_SUPPORT_ISOLATED = '1'
process.env.E2E_WORKFLOW_RECOVERY = '1'

// Run separately on the isolated support runner. The worker must be the only
// process serving this workspace, including while a timer is in flight.
export default defineConfig({
  ...support,
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 90_000,
  use: { ...support.use, trace: 'retain-on-failure' },
  projects: [
    {
      name: 'workflow-recovery',
      testMatch: /tests\/support\/.+\.recovery\.ts$/,
      use: devices['Desktop Chrome'],
    },
  ],
  webServer: [
    ...standIns,
    {
      command: 'bun e2e/support/stand-ins/monitor-target.ts',
      url: `${supportEnv().monitorTargetControlUrl}/__target/health`,
      reuseExistingServer: false,
      timeout: 30_000,
    },
    {
      command: 'bun e2e/support/stand-ins/fake-provider.ts',
      url: `${supportEnv().providerFakeUrl}/__fake/health`,
      reuseExistingServer: false,
      timeout: 30_000,
    },
  ],
})
