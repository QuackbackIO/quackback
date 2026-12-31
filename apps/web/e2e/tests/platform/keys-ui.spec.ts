/**
 * API keys in the browser: a teammate's own personal keys (/settings/api-keys)
 * and an admin's workspace keys (Settings > Developers). Journeys API-K-01,
 * API-K-04 (`@isolated`: the personal key policy is workspace-wide),
 * API-K-10, API-K-39 and API-K-40.
 *
 * Keys created in Settings are shown once. A CLI key goes only to the terminal.
 */
import { createHash } from 'node:crypto'
import { fromUuid, toUuid } from '@quackback/ids'
import type { Page } from '@playwright/test'
import { test, expect } from '../../support/fixtures'
import { waitForHydration } from '../../utils/helpers'
import { supportDb } from '../../support/db'
import { apiFor, createKey, eventsFor, expectJson } from '../../support/api-client'
import { callServerFn } from '../../support/server-fns'
import { ISOLATED, ISOLATED_SKIP } from '../../support/automation'
import { withSettings } from '../../support/isolated-settings'
import {
  expectForbidden,
  keyApi,
  makeBoard,
  makePost,
  sessionApi,
} from '../../product/api-rest-keys'

test.describe.configure({ timeout: 60_000 })

const ALL_SCOPES = [
  'read:feedback',
  'write:feedback',
  'write:changelog',
  'read:article',
  'write:article',
  'read:chat',
  'write:chat',
  'read:settings',
  'write:settings',
]
const DAY = 24 * 60 * 60 * 1000

/** The key value shown once in the open reveal dialog. */
async function revealedKey(page: Page): Promise<string> {
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByText('API key created')).toBeVisible({ timeout: 15_000 })
  const code = dialog.locator('code').filter({ hasText: /^qb_[0-9a-f]{48}$/ })
  await expect(code).toHaveCount(1)
  return (await code.textContent())!.trim()
}

/** The api_keys row (and its principal) by key name. */
async function keyByName(name: string) {
  const [row] = await supportDb()`SELECT k.id, k.kind, k.scopes, k.expires_at, k.key_prefix,
      k.created_by_id, p.id AS principal_id, p.role, p.display_name
    FROM api_keys k JOIN principal p ON p.id = k.principal_id WHERE k.name = ${name}`
  return row
}

test(
  'API-K-01 a teammate explicitly chooses access and keeps the default expiry',
  { tag: '@core' },
  async ({ browser, playwright, baseURL, marker, newTeammate }) => {
    const mate = await newTeammate({ roleKey: 'contributor' })
    const page = await mate.newPage(browser)
    await page.goto('/settings/api-keys')
    const dialog = page.getByRole('dialog')
    // The button works once the page has hydrated.
    await expect(async () => {
      await page.getByRole('button', { name: 'New key' }).click()
      await expect(dialog.getByLabel('Name')).toBeVisible({ timeout: 2_000 })
    }).toPass({ timeout: 20_000 })
    await dialog.getByLabel('Name').fill(marker)
    await expect(dialog.getByRole('radio', { name: '90 days' })).toHaveAttribute(
      'aria-checked',
      'true'
    )
    const create = dialog.getByRole('button', { name: 'Create key' })
    const choose = dialog.getByText('Choose at least one thing to allow.')
    await expect(choose).toBeVisible()
    await expect(create).toBeDisabled()
    await expect(dialog.locator('button[aria-pressed="true"]')).toHaveCount(0)
    await expect(dialog.getByRole('button', { name: /Plan & billing/ })).toHaveCount(0)

    // This teammate explicitly delegates every standard scope. Personal-only
    // grants must stay out of both the stored key and its creation event.
    for (const grant of [
      'Feedback: Read and write',
      'Changelog: Write',
      'Help Center: Read and write',
      'Conversations: Read and write',
      'Settings: Read and write',
    ]) {
      const chip = dialog.getByRole('button', { name: grant, exact: true })
      await chip.click()
      await expect(chip).toHaveAttribute('aria-pressed', 'true')
    }
    await expect(choose).toHaveCount(0)
    await expect(create).toBeEnabled()
    const before = Date.now()
    await create.click()
    await expect(
      page.getByRole('dialog').getByText(`Your API key ${marker} is ready.`)
    ).toBeVisible({
      timeout: 15_000,
    })
    const value = await revealedKey(page)
    await page.getByRole('button', { name: "I've saved my key" }).click()

    const row = await keyByName(marker)
    expect(row).toMatchObject({
      kind: 'personal',
      created_by_id: toUuid(mate.principalId as `principal_${string}`),
      key_prefix: value.slice(0, 12),
      role: 'member',
      display_name: marker,
    })
    expect(JSON.parse(row.scopes as string)).toEqual(ALL_SCOPES)
    const expires = new Date(row.expires_at as string).getTime()
    expect(expires).toBeGreaterThan(before + 90 * DAY - 60_000)
    expect(expires).toBeLessThan(Date.now() + 90 * DAY + 60_000)
    const [created] = await eventsFor(fromUuid('api_key', row.id as string), ['apikey.created'])
    expect(created.payload).toMatchObject({ kind: 'personal', scopes: ALL_SCOPES })

    const listed = page.locator('[data-slot="settings-list"] > *').filter({ hasText: marker })
    await expect(listed).toHaveCount(1)
    await expect(listed).toContainText(value.slice(0, 12))
    await expect(listed).toContainText('Never used')
    await expect(listed).toContainText('Expires')

    const api = await apiFor(playwright, baseURL, value)
    await expectJson(await api.get('/api/v1/boards'), 200)
    await api.dispose()
  }
)

test(
  'API-K-04 with the personal key policy off, new keys stop and existing ones keep working',
  { tag: ['@core', '@isolated'] },
  async ({ browser, playwright, baseURL, marker, newTeammate }) => {
    test.skip(!ISOLATED, ISOLATED_SKIP)
    const mate = await newTeammate({ roleKey: 'contributor' })
    const existing = createKey({ creatorEmail: mate.email, scopes: ['read:feedback'] })
    await withSettings({ developer_config: { personalApiKeysEnabled: false } }, async () => {
      const page = await mate.newPage(browser)
      await page.goto('/settings/api-keys')
      await expect(page.getByText('Your admin has turned off new personal keys.')).toBeVisible()
      await expect(page.getByRole('button', { name: 'New key' })).toBeDisabled()

      const session = await sessionApi(playwright, mate.userId)
      const res = await callServerFn<Record<string, unknown>>(session, 'createMyApiKeyFn', {
        name: marker,
        scopes: ['read:feedback'],
        expiry: '30d',
      })
      expect(res.data).toEqual({
        ok: false,
        code: 'POLICY_OFF',
        message: 'Your admin has turned off new personal keys.',
      })
      expect(await keyByName(marker)).toBeUndefined()

      const api = await apiFor(playwright, baseURL, existing.key)
      await expectJson(await api.get('/api/v1/boards'), 200)
      const renamed = await callServerFn<{ ok: boolean }>(session, 'renameMyApiKeyFn', {
        id: existing.id,
        name: `Renamed ${marker}`,
      })
      expect(renamed.data.ok).toBe(true)
      await api.dispose()
      await session.dispose()
    })
  }
)

test(
  'API-K-10 an admin creates a Contributor workspace key with Feedback read and write only',
  { tag: '@smoke' },
  async ({ asPerson, playwright, baseURL, people, marker }) => {
    const page = await asPerson('admin')
    await page.goto('/admin/settings/developers/workspace-keys/new')
    // Inputs keep their value once the page has hydrated.
    await expect(async () => {
      await page.getByRole('radio', { name: 'Contributor' }).click()
      await page.getByLabel('Name').fill(marker)
      await expect(page.getByLabel('Name')).toHaveValue(marker, { timeout: 1_000 })
      await expect(page.getByRole('radio', { name: 'Contributor' })).toBeChecked({ timeout: 1_000 })
    }).toPass({ timeout: 20_000 })
    for (const chip of [
      'Changelog: Write',
      'Help Center: Read and write',
      'Conversations: Read and write',
      'Settings: Read and write',
    ]) {
      await page.getByRole('button', { name: chip }).click()
    }
    await expect(page.getByRole('button', { name: 'Feedback: Read and write' })).toHaveAttribute(
      'aria-pressed',
      'true'
    )
    await page.getByRole('button', { name: 'Create key' }).click()
    const value = await revealedKey(page)

    const row = await keyByName(marker)
    expect(row).toMatchObject({ kind: 'workspace', expires_at: null, role: 'member' })
    expect(JSON.parse(row.scopes as string)).toEqual(['read:feedback', 'write:feedback'])
    const [grant] = await supportDb()`SELECT r.key FROM principal_role_assignments a
      JOIN roles r ON r.id = a.role_id WHERE a.principal_id = ${row.principal_id as string}`
    expect(grant.key).toBe('contributor')

    const owner = await keyApi(playwright, baseURL, {
      creatorEmail: people.people.admin.email,
      kind: 'workspace',
      roleKey: 'owner',
    })
    const board = await makeBoard(owner.api, marker)
    const api = await apiFor(playwright, baseURL, value)
    await makePost(api, board, `Post ${marker}`)
    await expectForbidden(
      await api.post('/api/v1/boards', { data: { name: `Nope ${marker}` } }),
      "Requires the 'board.manage' permission",
      { requiredPermission: 'board.manage' }
    )
    // Help center reads need read:article, which this key does not hold.
    await expectForbidden(
      await api.get('/api/v1/help-center/articles'),
      "This API key is missing the 'read:article' scope",
      { requiredScope: 'read:article' }
    )
    await api.dispose()
    await owner.api.dispose()
  }
)

for (const expired of [false, true]) {
  test(
    expired
      ? 'API-K-40 an expired CLI sign-in code cannot be approved or collected'
      : 'API-K-39 approve a CLI sign-in, collect the key once and revoke it in Settings',
    { tag: '@core' },
    async ({ request, browser, playwright, baseURL, newTeammate, marker }) => {
      const mate = await newTeammate({ roleKey: 'contributor' })
      const page = await mate.newPage(browser)
      const begin = await request.post('/api/cli', { data: { action: 'begin', device: marker } })
      expect(begin.status()).toBe(200)
      const { userCode, deviceCode } = await begin.json()
      const exchange = () => request.post('/api/cli', { data: { action: 'exchange', deviceCode } })
      expect(await expectJson(await exchange(), 202)).toEqual({ status: 'pending' })
      const sql = supportDb()
      const keys = () => sql`SELECT name, revoked_at FROM api_keys
        WHERE created_by_id = ${toUuid(mate.principalId)}`

      if (expired) {
        const hash = createHash('sha256').update(deviceCode).digest('hex')
        const rows = await sql`UPDATE verification SET expires_at = now() - interval '1 minute'
          WHERE identifier = ${'cli:login:waiting:' + hash} RETURNING id`
        expect(rows).toHaveLength(1)
      }
      await page.goto('/settings/api-keys?cli=1')
      const dialog = page.getByRole('dialog')
      await dialog.getByLabel('Code shown on your device').fill(userCode)
      const approve = dialog.getByRole('button', { name: 'Approve', exact: true })
      if (expired) {
        await expect(dialog.getByRole('alert')).toHaveText(
          'That code is not valid. Check it and try again.'
        )
        await expect(approve).toBeDisabled()
        expect(await expectJson(await exchange(), 410)).toEqual({ error: 'login_expired' })
        expect(await keys()).toEqual([])
        return
      }

      await expect(dialog.getByText(marker, { exact: true })).toBeVisible()
      await dialog.getByLabel('Name', { exact: true }).fill(marker)
      await dialog.getByRole('button', { name: 'Feedback: Read', exact: true }).click()
      await approve.click()
      await expect(page.getByRole('heading', { name: 'Approved', exact: true })).toBeVisible()
      expect(await keys()).toEqual([])

      const claims = await Promise.all([exchange(), exchange()])
      expect(claims.map((r) => r.status()).sort()).toEqual([200, 410])
      const granted = await claims.find((r) => r.status() === 200)!.json()
      expect(granted.status).toBe('approved')
      expect(await keys()).toEqual([{ name: marker, revoked_at: null }])
      const api = await apiFor(playwright, baseURL, granted.key)
      try {
        const identity = await expectJson(await api.get('/api/v1/me'), 200)
        expect(identity.data).toMatchObject({
          keyKind: 'personal',
          scopes: ['read:feedback'],
          scopePrincipalId: mate.principalId,
        })
        await page.goto('/settings/api-keys')
        const actions = page.getByRole('button', { name: `Actions for ${marker}`, exact: true })
        await waitForHydration(actions)
        await actions.click()
        await page.getByRole('menuitem', { name: 'Revoke', exact: true }).click()
        await page.getByRole('button', { name: 'Revoke key', exact: true }).click()
        await expect.poll(keys).toEqual([{ name: marker, revoked_at: expect.any(Date) }])
        await expect(actions).toHaveCount(0)
        expect((await api.get('/api/v1/me')).status()).toBe(401)
      } finally {
        await api.dispose()
      }
    }
  )
}
