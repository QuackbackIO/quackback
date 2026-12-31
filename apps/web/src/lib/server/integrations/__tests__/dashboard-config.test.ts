import { it, expect } from 'vitest'
import { createId } from '@quackback/ids'
import { normaliseStatusRules } from '@/lib/shared/status-rules'
import { ALL_PERMISSIONS, PERMISSIONS } from '@/lib/shared/permissions'
import { customerFieldPermissions } from '@/lib/shared/customer-fields'
import { dashboardConfig } from '../dashboard-config'
import { assertMayResumeSync } from '../sync-permissions'
const config = {
  channelId: 'https://example.invalid/private',
  webhookUrl: 'private',
  apiToken: 'private',
  statusSyncEnabled: true,
  webhookSecret: 'private',
  accessToken: 'private',
  apiKey: 'private',
  ticketStatusMappings: { Done: 'private' },
  externalWebhookId: 'private',
  unknownField: 'private',
}

it('keeps automatic credentials out of settings and shows a manual signing secret only to sync administrators', () => {
  const { ticketStatusMappings: _, ...automatic } = config
  expect(JSON.stringify(dashboardConfig(automatic, ALL_PERMISSIONS, false))).not.toContain(
    'private'
  )
  expect(dashboardConfig(config, ALL_PERMISSIONS, true).webhookSecret).toBe('private')
  const limited = ALL_PERMISSIONS.filter((p) => p !== PERMISSIONS.TICKET_VIEW_ALL)
  expect(JSON.stringify(dashboardConfig(config, limited, true))).not.toContain('private')
  expect(() => assertMayResumeSync(config, limited)).toThrow('Status sync')
  expect(() =>
    assertMayResumeSync({ ticketPushStatusMappings: { local: 'remote' } }, limited)
  ).toThrow('Status sync')
  expect(() => assertMayResumeSync({ ticketPushStatusMappings: {} }, limited)).not.toThrow()
})

it('round trips board-specific status rules without exposing provider-only fields', () => {
  const boardId = createId('board')
  const rule = {
    id: 'r1',
    boardId,
    externalStatus: 'Fixed',
    postStatusId: 'done',
    direction: 'both',
    notify: false,
  }
  const raw = {
    statusRules: [{ ...rule, providerSecret: 'private' }],
    statusMappings: { Old: 'old' },
  }
  const clean = dashboardConfig(raw, ALL_PERMISSIONS, false)
  expect(normaliseStatusRules(clean)).toEqual([rule])
  expect(JSON.stringify(clean)).not.toContain('private')
  const limited = ALL_PERMISSIONS.filter((p) => p !== PERMISSIONS.POST_VIEW_PRIVATE)
  expect(dashboardConfig(raw, limited, false)).not.toHaveProperty('statusRules')
  for (const statusRules of [[], [{ providerSecret: 'private' }]]) {
    const cleared = dashboardConfig({ ...raw, statusRules }, ALL_PERMISSIONS, false)
    expect(normaliseStatusRules(cleared)).toEqual([])
  }
})

it('limits label details and checks who can reactivate post creation', () => {
  const rule = { enabled: true, label: 'feedback', boardId: createId('board') }
  const raw = { labelToPost: { ...rule, providerSecret: 'private' } }
  expect(dashboardConfig(raw, ALL_PERMISSIONS, false).labelToPost).toEqual(rule)
  const limited = ALL_PERMISSIONS.filter((p) => p !== PERMISSIONS.POST_CREATE)
  expect(dashboardConfig(raw, limited, false).labelToPost).toEqual({ enabled: true })
  expect(() => assertMayResumeSync(raw, limited)).toThrow('create posts')
  expect(() => assertMayResumeSync({ labelToPost: { enabled: false } }, limited)).not.toThrow()
  expect(() =>
    assertMayResumeSync({ ...raw, statusSyncEnabled: true }, ALL_PERMISSIONS.values())
  ).not.toThrow()
  expect(() =>
    assertMayResumeSync({ ...raw, statusSyncEnabled: true }, [PERMISSIONS.POST_CREATE].values())
  ).toThrow('Status sync')
})

it('returns the saved field mappings to their editors without provider data or job identifiers', () => {
  const field = { external: 'plan', target: 'user', attributeKey: 'plan', enabled: true }
  const visible = { matchBy: 'email', fields: [field], lastSyncedAt: '2026-01-03T13:00:00Z' }
  const raw = {
    fieldSync: {
      ...visible,
      fields: [{ ...field, debug: 'provider detail' }],
      runId: '8f9f3321-ee55-4958-a0f0-67fd9e12cd37',
      providerState: 'internal',
    },
  }
  expect(dashboardConfig(raw, ALL_PERMISSIONS, false).fieldSync).toEqual(visible)
  expect(
    dashboardConfig({ fieldSync: { ...visible, fields: [] } }, ALL_PERMISSIONS, true).fieldSync
  ).toEqual({ ...visible, fields: [] })
  for (const missing of [PERMISSIONS.INTEGRATION_MANAGE, ...customerFieldPermissions]) {
    expect(
      dashboardConfig(
        raw,
        ALL_PERMISSIONS.filter((p) => p !== missing),
        false
      )
    ).not.toHaveProperty('fieldSync')
  }
  expect(
    dashboardConfig({ fieldSync: { ...visible, fields: [{}] } }, ALL_PERMISSIONS, false)
  ).not.toHaveProperty('fieldSync')
})
