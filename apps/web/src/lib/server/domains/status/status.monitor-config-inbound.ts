/**
 * An Inbound alert monitor's settings (status.monitor-config.ts applies
 * them): the field mapping stored as `check_config.inbound`, and the shared
 * signing secret sealed with the other secrets.
 *
 * - The mapping needs a state path and Down and Up values that do not
 *   overlap. An edit replaces it as a whole; left out, the stored one stays.
 * - Signing is on while the mapping names a `signatureHeader`, and then
 *   needs a secret: the one sent, else the stored one. Turning signing off,
 *   or switching type, drops the secret.
 */
import type { StatusCheckType } from '@/lib/server/db'
import { ValidationError } from '@/lib/shared/errors'
import type { InboundAlertMapping } from '@/lib/shared/status-inbound-alert'
import type { MonitorSettingsInput } from '@/lib/shared/status-monitor-config'
import { parsePath } from './monitor/inbound-alert'
import type { CheckSecrets } from './prober/prober-assignments'

function invalid(message: string): ValidationError {
  return new ValidationError('VALIDATION_ERROR', message)
}

/** The stored check config with an Inbound alert mapping set, or dropped. */
export function withInbound(
  config: Record<string, unknown> | null,
  mapping: InboundAlertMapping | null
): Record<string, unknown> | null {
  const { inbound: _dropped, ...rest } = config ?? {}
  const out = mapping ? { ...rest, inbound: mapping } : rest
  return Object.keys(out).length > 0 ? out : null
}

/** An Inbound alert mapping as stored: trimmed, each value once, empty optionals left out. */
function normalizeInbound(mapping: InboundAlertMapping): InboundAlertMapping {
  const unique = (values: string[]) => [
    ...new Map(values.map((v) => [v.trim().toLowerCase(), v.trim()])).values(),
  ]
  const out: InboundAlertMapping = {
    statePath: mapping.statePath.trim(),
    downValues: unique(mapping.downValues),
    upValues: unique(mapping.upValues),
  }
  if (mapping.messagePath) out.messagePath = mapping.messagePath.trim()
  if (mapping.alertIdPath) out.alertIdPath = mapping.alertIdPath.trim()
  if (mapping.signatureHeader) out.signatureHeader = mapping.signatureHeader.trim()
  if (mapping.timestampHeader) out.timestampHeader = mapping.timestampHeader.trim()
  if (mapping.staleMinutes !== undefined) out.staleMinutes = mapping.staleMinutes
  return out
}

function validateInbound(mapping: InboundAlertMapping | null): void {
  if (!mapping) throw invalid('Choose a payload shape, or enter the field that says the state.')
  for (const path of [mapping.statePath, mapping.messagePath, mapping.alertIdPath]) {
    if (path && !parsePath(path)) {
      throw invalid(`Enter ${path} as a field path, such as status or /data/state.`)
    }
  }
  if (mapping.timestampHeader && !mapping.signatureHeader) {
    throw invalid('A signed timestamp needs signed alerts: name the signature header too.')
  }
  const down = new Set(mapping.downValues.map((v) => v.toLowerCase()))
  const both = mapping.upValues.find((v) => down.has(v.toLowerCase()))
  if (both) throw invalid(`${both} cannot mean both Down and Up.`)
}

/**
 * The mapping after an edit: the one sent, else the stored one when the
 * monitor was already an Inbound alert monitor; null for other types.
 * Throws when an Inbound alert monitor would have none, or a bad one.
 */
export function resolveInboundMapping(
  checkType: StatusCheckType,
  current: { checkType: StatusCheckType; checkConfig: Record<string, unknown> | null },
  edit: Pick<MonitorSettingsInput, 'inbound' | 'intervalSeconds'>
): InboundAlertMapping | null {
  const edited = edit.inbound
  if (checkType !== 'inbound') {
    if (edited !== undefined) throw invalid('Only an Inbound alert monitor has a field mapping.')
    return null
  }
  const mapping = edited
    ? normalizeInbound(edited)
    : current.checkType === 'inbound'
      ? ((current.checkConfig?.inbound as InboundAlertMapping | undefined) ?? null)
      : null
  validateInbound(mapping)
  if (edit.intervalSeconds !== undefined) {
    throw invalid('An Inbound alert monitor is checked by its alerts, so it has no interval.')
  }
  return mapping
}

/**
 * The signing secret after an edit: the one sent, else the stored one, while
 * the mapping names a signature header; none otherwise.
 */
function resolveSigningSecret(
  edit: Pick<MonitorSettingsInput, 'signingSecret'>,
  mapping: InboundAlertMapping | null,
  stored: CheckSecrets | null
): string | undefined {
  if (!mapping?.signatureHeader) {
    if (edit.signingSecret !== undefined) {
      throw invalid('Name the header the signature is sent in to sign alerts.')
    }
    return undefined
  }
  const secret = edit.signingSecret ?? stored?.signingSecret
  if (!secret) throw invalid('Enter the shared secret signed alerts are checked with.')
  return secret
}

/**
 * The secrets to store once the edit's signing secret is applied to
 * `secrets` (undefined keeps the stored ones, null removes them).
 */
export function withSigningSecret(
  secrets: CheckSecrets | null | undefined,
  stored: CheckSecrets | null,
  edit: Pick<MonitorSettingsInput, 'signingSecret'>,
  mapping: InboundAlertMapping | null
): CheckSecrets | null | undefined {
  const signingSecret = resolveSigningSecret(edit, mapping, stored)
  if (secrets === undefined && signingSecret === stored?.signingSecret) return undefined
  const headers = (secrets === undefined ? stored : secrets)?.headers ?? []
  if (headers.length === 0 && !signingSecret) return null
  return {
    ...(headers.length > 0 && { headers }),
    ...(signingSecret && { signingSecret }),
  }
}
