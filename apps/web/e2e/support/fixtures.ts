/**
 * The support suite's Playwright `test`. Import it instead of @playwright/test:
 *
 *   import { test, expect } from '../../support/fixtures'
 *
 *   test('…', { tag: '@core' }, async ({ people, asPerson, marker }) => {
 *     const admin = await asPerson('admin')         // a signed-in Page
 *     ...
 *   })
 *
 * Fixtures:
 * - `people`      the seeded people and team ids (people.ts)
 * - `asPerson`    a new browser context signed in as a person; returns its Page
 * - `marker`      a string unique to this test, for subjects, emails, AI rules,
 *                 sink channels (the stand-ins are shared by every worker)
 * - `customerEmail` a fresh customer address on a domain nobody receives
 * - `newTeammate` a teammate (own role, teams, session) only this test uses
 * - (auto) every browser context a test opened is closed when it ends, so a
 *   helper's context cannot outlive its test and hold live streams that count
 *   against loopback's per-address cap
 */
import { readFileSync } from 'node:fs'
import { test as base, expect, type Page } from '@playwright/test'
import { closeSupportDb } from './db'
import {
  closeTeammateContexts,
  createTeammate,
  retireTeammates,
  type CreateTeammateOptions,
  type TestTeammate,
} from './teammates'
import {
  SEEDED_PEOPLE_FILE,
  personStatePath,
  type SeededPeople,
  type SupportPersonName,
} from './people'

interface SupportFixtures {
  marker: string
  customerEmail: string
  asPerson: (name: SupportPersonName) => Promise<Page>
  closeStrayContexts: void
  /** A teammate only this test uses (teammates.ts); closes their pages after. */
  newTeammate: (opts: Omit<CreateTeammateOptions, 'marker'>) => Promise<TestTeammate>
}

interface SupportWorkerFixtures {
  people: SeededPeople
  workerDb: void
}

export const test = base.extend<SupportFixtures, SupportWorkerFixtures>({
  // Local only: E2E_RECORD_VIDEO=1 films the built-in page as well as asPerson's windows.
  video: process.env.E2E_RECORD_VIDEO ? { mode: 'on', size: { width: 1600, height: 1000 } } : 'off',
  launchOptions: [
    process.env.E2E_RECORD_VIDEO ? { slowMo: Number(process.env.E2E_SLOW_MO ?? 1200) } : {},
    { scope: 'worker', option: true },
  ],
  people: [
    async ({}, use) => {
      await use(JSON.parse(readFileSync(SEEDED_PEOPLE_FILE, 'utf8')) as SeededPeople)
    },
    { scope: 'worker' },
  ],

  // Closes the worker's postgres client once the worker is done.
  workerDb: [
    async ({}, use) => {
      await use()
      await closeSupportDb()
    },
    { scope: 'worker', auto: true },
  ],

  marker: async ({}, use, testInfo) => {
    const slug = testInfo.titlePath
      .slice(-1)[0]
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .slice(0, 24)
      .replace(/-+$/, '')
    await use(`e2e-${slug}-${Date.now().toString(36)}-${testInfo.workerIndex}${testInfo.retry}`)
  },

  // Contexts open before the test (a describe's beforeAll) are left alone.
  closeStrayContexts: [
    async ({ browser }, use) => {
      const before = new Set(browser.contexts())
      await use()
      for (const context of browser.contexts()) {
        if (!before.has(context)) await context.close().catch(() => {})
      }
    },
    { auto: true },
  ],

  customerEmail: async ({ marker }, use) => {
    await use(`${marker}@customers.example`)
  },

  asPerson: async ({ browser }, use, testInfo) => {
    const contexts: Awaited<ReturnType<typeof browser.newContext>>[] = []
    await use(async (name) => {
      const context = await browser.newContext({
        storageState: personStatePath(name),
        ...(process.env.E2E_RECORD_VIDEO
          ? {
              recordVideo: {
                dir: testInfo.outputPath('video'),
                size: { width: 1600, height: 1000 },
              },
            }
          : {}),
      })
      contexts.push(context)
      return context.newPage()
    })
    for (const context of contexts) await context.close()
  },

  newTeammate: async ({ marker }, use) => {
    await use((opts) => createTeammate({ marker, ...opts }))
    await closeTeammateContexts()
    await retireTeammates()
  },
})

export { expect }
