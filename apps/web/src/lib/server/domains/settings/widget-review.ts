import { createHash } from 'node:crypto'
import { parseWidgetConfig, type SettingsRecord } from './settings.helpers'
import { supportedLanguagesOf } from './settings.languages'

/** Return the editable portion only. Do not let legacy settings or future
 * deployment and identity fields bleed into the settings response. */
export function widgetReview(row: SettingsRecord) {
  const config = parseWidgetConfig(row.widgetConfig)
  const {
    enabled,
    position,
    defaultBoard,
    launcherGreeting,
    launcherLabel,
    visitorAnalytics,
    visitorDeviceTracking,
    translations,
  } = config
  const { feedback, changelog, help, messenger, tickets, home } = config.tabs ?? {}
  const {
    welcomeMessage,
    offlineMessage,
    teamName,
    replyTime,
    preventRepliesWhenClosed,
    replyAlerts,
    titleAlerts,
  } = config.messenger ?? {}
  const { greeting, subtitle, headerStyle, gradient, pattern, showLogo, showTeamAvatars, cards } =
    config.home ?? {}
  const value = {
    enabled,
    position,
    defaultBoard,
    launcherGreeting,
    launcherLabel,
    visitorAnalytics,
    visitorDeviceTracking,
    tabs: { feedback, changelog, help, messenger, tickets, home },
    changelog: { announceOnLauncher: config.changelog?.announceOnLauncher },
    messenger: {
      welcomeMessage,
      offlineMessage,
      teamName,
      replyTime,
      preventRepliesWhenClosed,
      replyAlerts,
      titleAlerts,
    },
    home: {
      greeting,
      subtitle,
      headerStyle,
      gradient,
      pattern,
      showLogo,
      showTeamAvatars,
      cards: cards?.map(({ id, type, enabled, audience, title, subtitle, url }) => ({
        id,
        type,
        enabled,
        audience,
        title,
        subtitle,
        url,
      })),
    },
    translations: Object.fromEntries(
      Object.entries(translations ?? {}).map(([language, entry]) => [
        language,
        { welcomeMessage: entry?.welcomeMessage, offlineMessage: entry?.offlineMessage },
      ])
    ),
  }
  const languages = supportedLanguagesOf(row)
  const revision = createHash('sha256')
    .update(JSON.stringify({ config, languages, features: row.featureFlags }))
    .digest('hex')
  return { revision, value, languages }
}
