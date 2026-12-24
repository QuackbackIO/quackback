import { defineConfig, devices } from '@playwright/test'

const baseURL = process.env.PLAYWRIGHT_BASE_URL ?? 'http://acme.localhost:3000'

/**
 * Playwright configuration for Quackback E2E tests
 * @see https://playwright.dev/docs/test-configuration
 */
export default defineConfig({
  testDir: './e2e',

  /* Run tests in files in parallel */
  fullyParallel: true,

  /* Fail the build on CI if you accidentally left test.only in the source code */
  forbidOnly: !!process.env.CI,

  /* Retry on CI only (the nightly e2e-full job passes --retries=1) */
  retries: process.env.CI ? 2 : 0,

  /* Use 1 worker per shard in CI (the e2e-full shard matrix provides the
     parallelism; 1 worker keeps specs that change workspace settings apart) */
  workers: process.env.CI ? 1 : undefined,

  /* Reporter to use - blob for CI (enables sharding/merging), html for local */
  reporter: process.env.CI
    ? [['blob', { outputDir: 'blob-report' }], ['list']]
    : [['html', { outputFolder: 'playwright-report' }], ['list']],

  /* Shared settings for all the projects below */
  use: {
    /* Base URL for workspace subdomain (acme workspace from seed data) */
    baseURL,

    /* Collect trace when retrying the failed test */
    trace: 'on-first-retry',

    /* Screenshot on failure */
    screenshot: 'only-on-failure',
  },

  /* Configure projects for major browsers */
  projects: [
    /* Setup project - authenticates and saves state */
    {
      name: 'setup',
      testMatch: /global-setup\.ts/,
      teardown: 'cleanup',
    },
    {
      name: 'cleanup',
      testMatch: /global-teardown\.ts/,
    },

    /* Main test project using authenticated state (admin tests only) */
    {
      name: 'chromium',
      use: {
        ...devices['Desktop Chrome'],
        /* Use larger viewport to ensure detail panels are visible */
        viewport: { width: 1920, height: 1080 },
        /* Use saved auth state */
        storageState: 'e2e/.auth/admin.json',
      },
      dependencies: ['setup'],
      /* Only run admin tests (authenticated) */
      testMatch: /tests\/admin\/.+\.spec\.ts/,
    },

    /* Auth tests need fresh session (no stored state) */
    {
      name: 'chromium-auth',
      use: {
        ...devices['Desktop Chrome'],
        /* No stored auth state - tests manage their own auth */
      },
      /* (1b) in unified-login opens a context with the admin session that
         setup saves. A shard that holds no admin tests would otherwise read a
         missing or stale e2e/.auth/admin.json. */
      dependencies: ['setup'],
      testMatch: /tests\/auth\/.+\.spec\.ts/,
    },

    /* Tests that don't need authentication (public portal) */
    {
      name: 'chromium-public',
      use: {
        ...devices['Desktop Chrome'],
      },
      testMatch: /tests\/public\/.+\.spec\.ts/,
    },

    /* Widget surface tests — anonymous visitor loading /widget directly
       (no stored auth state; the widget mints its own anonymous session). */
    {
      name: 'chromium-widget',
      use: {
        ...devices['Desktop Chrome'],
      },
      testMatch: /tests\/widget\/.+\.spec\.ts/,
    },
  ],

  /* Run local dev server before starting the tests */
  webServer: {
    // Bind every interface and wait on the health probe. Vite's default
    // localhost can be IPv6-only, and the first homepage request can 503
    // while Nitro is still coming up (`Vite environment "nitro" is unavailable`).
    command: 'bun --env-file=../../.env vite dev --host 0.0.0.0 --port 3000',
    url: `${baseURL}/api/health/ready`,
    reuseExistingServer: process.env.PLAYWRIGHT_REUSE_SERVER === '1' || !process.env.CI,
    // The widget specs open the test-only host page (/e2e/widget), which is
    // served only with this flag on a loopback BASE_URL. A server started by
    // hand needs it in its own environment.
    env: { E2E_HARNESS: '1' },
    timeout: 180 * 1000,
  },

  /* Timeout for each test */
  timeout: 30 * 1000,

  /* Timeout for each assertion */
  expect: {
    timeout: 5 * 1000,
  },
})
