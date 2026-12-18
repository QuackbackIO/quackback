/**
 * Helpers for the workspace email switch journeys (EML-SWITCH-*),
 * e2e/tests/platform/email-switches.spec.ts and
 * e2e/tests/support/settings-isolated-email-switches.spec.ts.
 *
 * Switches change through the REST API (GET/PATCH /api/v1/settings/email/switches)
 * with a personal key, so the call acts with its creator's permissions. A
 * switch is workspace-wide: a test that turns one off runs in the isolated job
 * and wraps its body in `withEmailSwitchesRestored`, which writes the settings
 * columns every switch lives in back as they were.
 */
import { expect, type APIRequestContext } from '@playwright/test'
import { expectJson, type Wire } from '../support/api-client'
import { restoreSettings, snapshotSettings } from '../support/isolated-settings'
import { ISOLATED } from '../support/automation'

export interface EmailSwitch {
  id: string
  module: string
  audience: string
  mode: string
  on: boolean
  canChange: boolean
}

/** Every workspace email, as the key sees it. */
export async function listSwitches(api: APIRequestContext): Promise<EmailSwitch[]> {
  const body = await expectJson(await api.get('/api/v1/settings/email/switches'), 200)
  return body.data as EmailSwitch[]
}

/** PATCH one switch; the raw response, for a test that expects a refusal. */
export function patchSwitch(api: APIRequestContext, purposeId: string, on: boolean) {
  return api.patch(`/api/v1/settings/email/switches/${purposeId}`, { data: { on } })
}

/** Turn one email on or off and check the answer says so. */
export async function setSwitch(
  api: APIRequestContext,
  purposeId: string,
  on: boolean
): Promise<EmailSwitch> {
  const body: Wire = await expectJson(await patchSwitch(api, purposeId, on), 200)
  expect(body.data).toMatchObject({ id: purposeId, on })
  return body.data as EmailSwitch
}

/**
 * Run `body` and always put every email switch back as it was: the sparse
 * `emailSettings` map and the changelog, status and auto-ack settings live in
 * `metadata`, moderation decisions in `portal_config`. Isolated job only.
 */
export async function withEmailSwitchesRestored<T>(body: () => Promise<T>): Promise<T> {
  if (!ISOLATED) throw new Error('withEmailSwitchesRestored outside the isolated job')
  const snapshot = await snapshotSettings(['metadata', 'portal_config'])
  try {
    return await body()
  } finally {
    await restoreSettings(snapshot)
  }
}
