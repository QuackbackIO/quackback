import { defineConfig } from 'vitest/config'
import path from 'path'
import { serverWorkers } from './apps/web/src/lib/build/server-workers'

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
      '**/*-integration.test.ts',
      // Widget package has its own vitest.config.ts with happy-dom — run via
      // `bun run --cwd packages/widget test`. Don't double-run from the root.
      'packages/widget/**',
    ],
    // Use ts-node or vite's transformation instead of stripping
    typecheck: {
      enabled: false,
    },
    env: {
      DATABASE_URL:
        process.env.TEST_DATABASE_URL ??
        'postgresql://postgres:password@localhost:5432/quackback_test',
    },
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
