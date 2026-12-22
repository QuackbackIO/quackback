import { type SettingsEffect } from '@/lib/shared/assistant/settings-proposals'
import {
  parseWidgetConfig,
  type SettingsRecord,
} from '@/lib/server/domains/settings/settings.helpers'
import { resolveFeatureFlags } from '@/lib/server/domains/settings/settings.types'

const MESSENGER_SWITCH = 'messenger.enabled'

/**
 * Messenger is live when Support is on, the widget is on and its Messages tab
 * is shown. Turning it off flips only the Messages tab, as the Messenger
 * page's own switch does; turning it on also turns on what it needs.
 */
export function messengerEffects(row: SettingsRecord, enabled: boolean): SettingsEffect[] {
  if (!enabled) return ['messengerTab']
  const effects: SettingsEffect[] = ['messengerTab']
  if (!parseWidgetConfig(row.widgetConfig).enabled) effects.push('widget')
  if (!resolveFeatureFlags(row.featureFlags).supportInbox)
    effects.push('supportInbox', 'messengerEnabled', 'portalSupport')
  return effects
}

// Keep secondary writes visible to everyone reviewing a proposal. These
// are the switches featureFlagsWrite sets, even if one is already on.
export function activationEffects(
  row: SettingsRecord,
  id: string,
  enabled: boolean
): SettingsEffect[] | undefined {
  if (id === MESSENGER_SWITCH) return messengerEffects(row, enabled)
  if (!enabled) return
  if (id === 'modules.supportInbox')
    return ['widget', 'messengerTab', 'messengerEnabled', 'portalSupport']
  if (id === 'modules.helpCenter') return ['helpTab']
  if (id === 'modules.statusPage') return ['statusEnabled']
}
