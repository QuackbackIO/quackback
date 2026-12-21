import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const execute = promisify(execFile)
const web = fileURLToPath(new URL('../../', import.meta.url))
export function integration(context) {
  return runHttpTests(context, ['api-integration', 'api-integration-advanced', 'help-center-api'])
}

// Run these in a separate synthetic workspace. Together the two suites exceed
// the key's minute quota before the last cleanup requests have completed.
export function webhookIntegration(context) {
  return runHttpTests(context, ['webhooks-integration'])
}

async function runHttpTests({ api, check, dir, env, file, keys, origin, read }, names) {
  const tests = names.map((name) => 'src/lib/server/domains/api/__tests__/' + name + '.test.ts')
  let passed
  await check(
    'Run the live API suites with both keys and require assertions in every test',
    async () => {
      assert.ok(keys.member && keys.member !== keys.admin)
      for (const path of ['boards', 'posts', 'principals'])
        assert.ok((await api(path)).data.length > 0)
      // These tests normally tolerate absent credentials, fixtures or a stopped
      // server by returning early. Make those conditions fail here, including
      // cases with no assertions. Keep Vite away from ambient workspace .env files.
      const config = {
        envDir: false,
        cacheDir: join(dir, 'vite'),
        test: {
          include: tests,
          environment: 'node',
          fileParallelism: false,
          expect: { requireAssertions: true },
          testTimeout: 20000,
        },
      }
      await file('vitest.live.mjs', 'export default ' + JSON.stringify(config))
      const args = [
        resolve(web, '../../node_modules/vitest/vitest.mjs'),
        'run',
        '--config',
        join(dir, 'vitest.live.mjs'),
        '--reporter=json',
        '--outputFile=' + join(dir, 'api-tests.json'),
      ]
      const failure = await execute(process.execPath, args, {
        cwd: web,
        timeout: 90000,
        env: {
          ...env,
          NODE_ENV: 'test',
          API_BASE_URL: origin + '/api/v1',
          API_KEY: keys.admin,
          MEMBER_API_KEY: keys.member,
          REQUIRE_LIVE_API: 'true',
          SKIP_INTEGRATION: 'false',
        },
      }).then(
        () => null,
        (error) => error
      )
      const report = await read('api-tests.json').catch(() => {
        throw failure ?? Error('Missing Vitest results')
      })
      const results = report.testResults.flatMap((suite) => suite.assertionResults)
      const missing = results.filter((r) => r.status !== 'passed')
      if (missing.length) {
        throw Error(
          missing.length +
            ' API failures/skips. ' +
            missing
              .map((r) => r.title + ' ' + (r.failureMessages?.[0]?.split('\n')[0] || r.status))
              .join(', ')
        )
      }
      if (failure) {
        const suites = report.testResults.filter((suite) => suite.status === 'failed')
        if (suites.length) {
          throw Error(
            'HTTP suite setup or cleanup failed in ' +
              suites.map((suite) => suite.name.split('/').at(-1)).join(', ')
          )
        }
        throw failure
      }
      assert.equal(report.testResults.length, tests.length)
      assert.ok(report.testResults.every((s) => s.assertionResults.length > 0))
      assert.equal(results.length, report.numTotalTests)
      assert.equal(results.length, report.numPassedTests)
      assert.ok(report.success)
      passed = results.length
    }
  )
  return passed
}
