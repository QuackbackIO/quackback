import { defineConfig, devices } from '@playwright/test'
import support, { standIns } from './playwright.support.config'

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
  webServer: standIns,
})
