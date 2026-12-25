import { defineConfig } from 'vitest/config'
import path from 'path'
import { serverWorkers } from './apps/web/src/lib/build/server-workers'
import {
  testDatabaseEnv,
  testRunEnvironment,
} from './apps/web/src/lib/server/__tests__/test-database'

export default defineConfig({
  // Server code imports its worker-thread scripts with `?server-worker`.
  plugins: [serverWorkers()],
  test: {
    globals: true,
    environment: 'node',
    // GitHub-hosted ubuntu-latest is 4 vCPU. Default maxWorkers is ~50% of
    // cores, which leaves half the runner idle. Pin to 4 in CI; locally leave
    // headroom for the rest of the machine. Isolation stays on: turning it
    // off leaked vi.mock state across files (~200 failures on a shard).
    maxWorkers: process.env.CI ? 4 : undefined,
    fileParallelism: true,
    pool: 'forks',
    // Many server tests do a first-time dynamic import() inside the test body
    // (the vi.mock factory pattern). Under parallel CPU contention that load
    // can exceed the 5s default — and a timeout firing mid-import() corrupts
    // the module graph for later tests. 20s gives headroom; genuine hangs
    // still fail well before the suite stalls.
    testTimeout: 20000,
    include: ['**/*.test.ts', '**/*.test.tsx'],
    setupFiles: [path.resolve(__dirname, './vitest.setup.ts')],
    // Checks the test database once, before any file runs.
    globalSetup: [
      path.resolve(__dirname, './apps/web/src/lib/server/__tests__/test-database-preflight.ts'),
    ],
    exclude: [
      '**/node_modules/**',
      '**/.next/**',
      '**/e2e/**',
      '**/.output/**',
      // Isolated git worktrees live here; they are separate checkouts with
      // their own deps and must not be run by the parent repo's suite.
      '**/.claude/**',
      // Mutation-test sandboxes: copies of the tree a mutation run works in.
      '**/.stryker-tmp/**',
      // The live API job runs these with a seeded server and the web Vitest config.
      // Other integration suites use local fixtures and belong in the root suite.
      'apps/web/src/lib/server/domains/api/__tests__/api-integration.test.ts',
      'apps/web/src/lib/server/domains/api/__tests__/api-integration-advanced.test.ts',
      'apps/web/src/lib/server/domains/api/__tests__/webhooks-integration.test.ts',
      // Widget package has its own vitest.config.ts with happy-dom — run via
      // `bun run --cwd packages/widget test`. Don't double-run from the root.
      'packages/widget/**',
    ],
    // Use ts-node or vite's transformation instead of stripping
    typecheck: {
      enabled: false,
    },
    // Database tests use TEST_DATABASE_URL (from the environment, or else
    // from .env) and nothing else. The workers' DATABASE_URL is always
    // replaced: with that database, or with a closed port when none was
    // chosen, so the shell's or .env's DATABASE_URL (the development
    // database) never reaches a test.
    env: testDatabaseEnv(testRunEnvironment(__dirname).env),
    // Run the CIMD fetch transport through Vite so its tests can stand in for
    // DNS and the address classifier (cimd-transport.test.ts).
    server: { deps: { inline: ['@better-auth/cimd'] } },
    deps: {
      optimizer: {
        ssr: {
          enabled: true,
          // zod's entry does `import * as z from './v4/classic/external.js'`
          // then `export * from` the same module plus `export { z }`. Vite's
          // SSR transform drops the `z` binding in that combination, so
          // `import { z } from 'zod'` lands as undefined and every schema in
          // the codebase throws on load. Pre-bundling zod with esbuild
          // sidesteps the SSR transform and re-exports it correctly.
          // Externalizing it instead does NOT help — verified.
          include: ['zod'],
        },
      },
    },
  },
  esbuild: {
    // Disable esbuild's strip-only mode to properly handle TypeScript features
    tsconfigRaw: {
      compilerOptions: {
        useDefineForClassFields: false,
      },
    },
  },
  resolve: {
    alias: {
      '@quackback/db/client': path.resolve(__dirname, './packages/db/src/client.ts'),
      '@quackback/db/schema-version': path.resolve(
        __dirname,
        './packages/db/src/schema-version.ts'
      ),
      '@quackback/db/schema-ops': path.resolve(__dirname, './packages/db/src/schema-ops.ts'),
      '@quackback/db/upgrade-state': path.resolve(__dirname, './packages/db/src/upgrade-state.ts'),
      '@quackback/db/migrate': path.resolve(__dirname, './packages/db/src/upgrade.ts'),
      '@quackback/db/schema': path.resolve(__dirname, './packages/db/src/schema/index.ts'),
      '@quackback/db/types': path.resolve(__dirname, './packages/db/src/types.ts'),
      '@quackback/db/email/personal-email-domains': path.resolve(
        __dirname,
        './packages/db/src/email/personal-email-domains.ts'
      ),
      '@quackback/db': path.resolve(__dirname, './packages/db/index.ts'),
      // Path alias for apps/web (matches tsconfig.json baseUrl: "./src" + "@/*": ["./*"])
      '@': path.resolve(__dirname, './apps/web/src'),
    },
  },
})
