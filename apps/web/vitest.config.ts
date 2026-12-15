import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'
import path from 'path'
import { serverWorkers } from './src/lib/build/server-workers'
import { testDatabaseEnv, testRunEnvironment } from './src/lib/server/__tests__/test-database'

export default defineConfig({
  plugins: [react(), serverWorkers()],
  test: {
    globals: true,
    environment: 'happy-dom',
    maxWorkers: process.env.CI ? 4 : undefined,
    fileParallelism: true,
    pool: 'forks',
    // The default 5s is too tight for a ~590-file suite run fully in parallel:
    // a test's first `await import()` of a heavy module graph pays that graph's
    // esbuild transform inside the timed body, and under CPU saturation that
    // alone can edge past 5s and flake. 15s gives headroom without hiding a real
    // hang for long. (Heavy suites additionally hoist their SUT to a static
    // import so the transform is paid at file load — see the changelog tests.)
    testTimeout: 15_000,
    include: ['src/**/*.test.tsx', 'src/**/*.test.ts'],
    // Run the CIMD fetch transport through Vite so its tests can stand in for
    // DNS (cimd-transport.test.ts). Matches the root config.
    server: { deps: { inline: ['@better-auth/cimd'] } },
    setupFiles: [path.resolve(__dirname, '../../vitest.setup.ts')],
    globalSetup: [path.resolve(__dirname, './src/lib/server/__tests__/test-database-preflight.ts')],
    exclude: ['**/node_modules/**', '**/.output/**', '**/e2e/**'],
    // Same rule as the root config: TEST_DATABASE_URL chooses the database,
    // and DATABASE_URL from the shell never reaches a test.
    env: testDatabaseEnv(testRunEnvironment(path.resolve(__dirname, '../..')).env),
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
})
