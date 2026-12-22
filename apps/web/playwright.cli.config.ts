// Use the production build, setup project, disposable database and local
// providers from the product suite. Keep the packaged CLI optional for CI.
import { defineConfig, devices } from '@playwright/test'
import product from './playwright.product.config'
import { supportEnv } from './e2e/support/env'

const host = new URL(supportEnv().databaseUrl).hostname
if (!['localhost', '127.0.0.1', '[::1]'].includes(host))
  throw new Error('Use a local E2E database for the CLI transfer tests.')

const engines = { chromium: 'Desktop Chrome', webkit: 'Desktop Safari', firefox: 'Desktop Firefox' }
const browserName = process.env.CLI_QA_BROWSER ?? 'chromium'
if (browserName !== 'chromium' && browserName !== 'firefox' && browserName !== 'webkit')
  throw new Error('Choose chromium, webkit or firefox for CLI_QA_BROWSER.')
const use = {
  ...devices[engines[browserName]],
  browserName,
  viewport: { width: 1600, height: 1000 },
} as const
const setup = product.projects?.find((p) => p.name === 'product-setup')
if (!setup) throw new Error('Missing product setup.')
export default defineConfig({
  ...product,
  retries: 0,
  workers: 1,
  fullyParallel: false,
  projects: [
    { ...setup, use },
    {
      name: 'transfers',
      testMatch:
        /tests\/(feedback\/admin-import-export|changelog\/subscriptions|status\/(admin-subscribers|monitors-inbound))\.spec\.ts$/,
      grep: /FBA-X-|CHG-S-25|STA-A-52|STA-A-53|STA-A-55|STA-M-31/,
      dependencies: ['product-setup'],
      use,
    },
    {
      name: 'cli-ui',
      testDir: './scripts/cli-qa',
      testMatch: /cli-product\.pw\.ts$/,
      dependencies: ['product-setup'],
      use,
    },
  ],
})
