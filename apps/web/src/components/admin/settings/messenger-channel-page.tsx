import { FormattedMessage, useIntl } from 'react-intl'
import { useState, useTransition, type KeyboardEvent, type ReactNode } from 'react'
import { useRouter, Link } from '@tanstack/react-router'
import { useSuspenseQuery } from '@tanstack/react-query'
import { settingsQueries } from '@/lib/client/queries/settings'
import { useUpdatePortalConfig, useUpdateWidgetConfig } from '@/lib/client/mutations/settings'
import { SettingsPage } from '@/components/admin/settings/settings-page'
import { moduleCrumb } from '@/components/admin/settings/settings-nav-sections'
import { SettingsCard } from '@/components/admin/settings/settings-card'
import { SettingRow, SettingRows } from '@/components/admin/settings/setting-row'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { cn } from '@/lib/shared/utils'
import type { SupportedLocale } from '@/lib/shared/i18n'
import { hasText, MESSENGER_TEXT_LIMITS, type SettingsTexts } from '@/lib/shared/settings-texts'
import type { WidgetTranslations } from '@/lib/shared/widget/translations'
import { settingsTextsQueries } from '@/lib/client/queries/settings-texts'
import { draftMessengerTextsFn } from '@/lib/server/functions/settings-texts-drafts'
import {
  LanguageTexts,
  type LanguageTextField,
} from '@/components/admin/settings/language/language-texts'
import { settingsPageTitle } from '@/lib/shared/settings-pages'
import { INLINE_LINK } from '@/components/admin/settings/inline-link'
import type { ReplyTime } from '@/lib/shared/widget/reply-time'
import { arrowStep } from '@/lib/client/arrow-step'

/** The Support module's crumb, named as the settings nav names it. */
const supportCrumb = moduleCrumb('/admin/settings/support')

// Type-only import: the options live here so this page pulls no shared
// runtime module (or chunk) in with the widget.
const REPLY_TIME_OPTIONS: ReplyTime[] = ['minutes', 'hour', 'hours', 'day', 'off']

/** A small pill button, picked or not (reply time). */
function pillClass(selected: boolean) {
  return cn(
    'inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-medium',
    selected
      ? 'border-primary bg-primary/10 text-foreground'
      : 'border-border/50 text-muted-foreground hover:text-foreground'
  )
}

export function MessengerChannelPage() {
  const intl = useIntl()
  const router = useRouter()
  const updateWidgetConfig = useUpdateWidgetConfig()
  const updatePortalConfig = useUpdatePortalConfig()
  const widgetConfigQuery = useSuspenseQuery(settingsQueries.widgetConfig())
  const portalConfigQuery = useSuspenseQuery(settingsQueries.portalConfig())
  const config = widgetConfigQuery.data
  const messengerConfig = config.messenger
  const assistant = messengerConfig?.assistant
  const [isPending, startTransition] = useTransition()
  const [savingField, setSavingField] = useState<string | null>(null)
  const [widgetMessenger, setWidgetMessenger] = useState(config.tabs?.messenger ?? true)
  const [portalSupportEnabled, setPortalSupportEnabled] = useState(
    portalConfigQuery.data?.support?.enabled ?? true
  )
  // The stored flag is the opposite of the switch: reopening is allowed unless replies are prevented.
  const [reopenOnReply, setReopenOnReply] = useState(
    !(messengerConfig?.preventRepliesWhenClosed ?? false)
  )
  const [teamName, setTeamName] = useState(messengerConfig?.teamName ?? '')
  // Absent or unknown reads as under an hour (the shared DEFAULT_REPLY_TIME).
  const storedReplyTime = messengerConfig?.replyTime
  const [replyTime, setReplyTime] = useState<ReplyTime>(
    storedReplyTime && REPLY_TIME_OPTIONS.includes(storedReplyTime) ? storedReplyTime : 'hour'
  )

  function chooseReplyTime(value: ReplyTime) {
    if (value === replyTime) return
    const prev = replyTime
    setReplyTime(value)
    persist('replyTime', { messenger: { replyTime: value } }, () => setReplyTime(prev))
  }

  // Radio-group keys: arrows move the choice (wrapping) and focus with it.
  function onReplyTimeKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const step = arrowStep(event, { vertical: true })
    if (step === 0) return
    event.preventDefault()
    const count = REPLY_TIME_OPTIONS.length
    const index = (REPLY_TIME_OPTIONS.indexOf(replyTime) + step + count) % count
    chooseReplyTime(REPLY_TIME_OPTIONS[index])
    event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="radio"]')[index]?.focus()
  }
  const [translations, setTranslations] = useState<WidgetTranslations>(config.translations ?? {})
  const languages = useSuspenseQuery(settingsTextsQueries.messenger()).data

  async function persist(
    field: string,
    data: Parameters<typeof updateWidgetConfig.mutateAsync>[0],
    revert?: () => void
  ) {
    setSavingField(field)
    try {
      await updateWidgetConfig.mutateAsync(data)
      startTransition(() => router.invalidate())
    } catch {
      revert?.()
    } finally {
      setSavingField(null)
    }
  }

  // The default language's texts are the messenger's own; every other language
  // has an entry in `translations`. An entry for the default language is from
  // when another language was the default, and is what its readers see.
  const { defaultLanguage } = languages
  const savedTexts = (language: string) => ({
    ...(language === defaultLanguage && {
      welcomeMessage: messengerConfig?.welcomeMessage,
      offlineMessage: messengerConfig?.offlineMessage,
    }),
    ...translations[language],
  })

  function saveTexts(language: string, next: SettingsTexts) {
    const saved = {
      welcomeMessage: next.welcomeMessage?.trim() ?? '',
      offlineMessage: next.offlineMessage?.trim() ?? '',
    }
    // The whole map is saved: languages that are not listed keep their texts.
    const { [language]: entry, ...others } = translations
    if (language === defaultLanguage) {
      setTranslations(others)
      void persist('texts', { messenger: saved, ...(entry ? { translations: others } : {}) })
      return
    }
    const kept = Object.fromEntries(Object.entries(saved).filter(([, text]) => text !== ''))
    const all = hasText(kept) ? { ...others, [language]: kept } : others
    setTranslations(all)
    void persist('texts', { translations: all })
  }

  const textFields: LanguageTextField[] = [
    {
      key: 'welcomeMessage',
      id: 'messenger-welcome',
      multiline: true,
      maxLength: MESSENGER_TEXT_LIMITS.welcomeMessage,
      label: intl.formatMessage({
        id: 'admin.settings.channelPages.messenger.welcomeMessage',
        defaultMessage: 'Welcome message',
      }),
      placeholder: intl.formatMessage({
        id: 'admin.settings.channelPages.messenger.hiHowCanWe',
        defaultMessage: 'Hi, how can we help you today?',
      }),
      hint: (
        <FormattedMessage
          id="admin.settings.channelPages.messenger.welcomeHint"
          defaultMessage="Greets a customer opening a new conversation. <code>{token}</code> inserts their name."
          values={{
            token: '{{first_name}}',
            code: (chunks: ReactNode) => (
              <code className="rounded bg-muted px-1 py-0.5 text-[11px]" dir="ltr">
                {chunks}
              </code>
            ),
          }}
        />
      ),
    },
    {
      key: 'offlineMessage',
      id: 'messenger-offline',
      multiline: true,
      maxLength: MESSENGER_TEXT_LIMITS.offlineMessage,
      label: intl.formatMessage({
        id: 'admin.settings.channelPages.messenger.offlineMessage',
        defaultMessage: 'Offline message',
      }),
      placeholder: intl.formatMessage({
        id: 'admin.settings.channelPages.messenger.wereAwayRightNow',
        defaultMessage: "We're away right now. Leave a message and we'll get back to you by email.",
      }),
      hint: (
        <FormattedMessage
          id="admin.settings.channelPages.messenger.offlineHint"
          defaultMessage="Shown outside <link>office hours</link> or when nobody is online."
          values={{
            link: (chunks: ReactNode) => (
              <Link to="/admin/settings/office-hours" className={INLINE_LINK}>
                {chunks}
              </Link>
            ),
          }}
        />
      ),
    },
  ]

  const isBusy = savingField !== null || isPending

  return (
    <SettingsPage
      page="/admin/settings/channels/messenger"
      description={intl.formatMessage({
        id: 'admin.settings.channelPages.messenger.liveChatInThe',
        defaultMessage: 'Live chat in the widget and on the portal.',
      })}
      crumbs={[
        {
          ...supportCrumb,
          label: settingsPageTitle(intl, supportCrumb.to, supportCrumb.label),
        },
        {
          label: settingsPageTitle(intl, '/admin/settings/channels', 'Channels'),
          to: '/admin/settings/channels',
        },
      ]}
    >
      <SettingsCard
        title={intl.formatMessage({
          id: 'admin.settings.channelPages.messenger.surfaces',
          defaultMessage: 'Surfaces',
        })}
        description={intl.formatMessage({
          id: 'admin.settings.channelPages.messenger.whereCustomersCanStart',
          defaultMessage: 'Where customers can start conversations.',
        })}
      >
        <SettingRows>
          <SettingRow
            label={intl.formatMessage({
              id: 'admin.settings.channelPages.messenger.widget',
              defaultMessage: 'Widget',
            })}
            description={intl.formatMessage({
              id: 'admin.settings.channelPages.messenger.showTheMessagesTab',
              defaultMessage: 'Show the Messages tab in the widget.',
            })}
            htmlFor="widget-messenger-tab"
            control={
              <Switch
                id="widget-messenger-tab"
                checked={widgetMessenger}
                onCheckedChange={(checked) => {
                  setWidgetMessenger(checked)
                  persist('widgetMessenger', { tabs: { messenger: checked } }, () =>
                    setWidgetMessenger(!checked)
                  )
                }}
                disabled={isBusy}
              />
            }
          />
          <SettingRow
            label={intl.formatMessage({
              id: 'admin.settings.channelPages.messenger.portalChats',
              defaultMessage: 'Portal chats',
            })}
            description={intl.formatMessage({
              id: 'admin.settings.channelPages.messenger.letSignedInCustomers',
              defaultMessage:
                "Let signed-in customers start new conversations from the portal's Support tab.",
            })}
            htmlFor="portal-support-enabled"
            control={
              <Switch
                id="portal-support-enabled"
                checked={portalSupportEnabled}
                onCheckedChange={async (checked) => {
                  setPortalSupportEnabled(checked)
                  setSavingField('portalSupport')
                  try {
                    await updatePortalConfig.mutateAsync({ support: { enabled: checked } })
                    startTransition(() => router.invalidate())
                  } catch {
                    setPortalSupportEnabled(!checked)
                  } finally {
                    setSavingField(null)
                  }
                }}
                disabled={isBusy}
              />
            }
          />
        </SettingRows>
      </SettingsCard>

      <SettingsCard
        title={intl.formatMessage({
          id: 'admin.settings.channelPages.messenger.messaging',
          defaultMessage: 'Messaging',
        })}
        description={intl.formatMessage({
          id: 'admin.settings.channelPages.messenger.greetingTeamNameAnd',
          defaultMessage: 'Greeting, team name and reply time shown to visitors.',
        })}
      >
        <div className="space-y-5">
          <div className="space-y-1.5">
            <Label htmlFor="messenger-team-name">
              <FormattedMessage
                id="admin.settings.channelPages.messenger.teamName"
                defaultMessage="Team name"
              />
            </Label>
            <Input
              id="messenger-team-name"
              value={teamName}
              maxLength={80}
              placeholder={intl.formatMessage({
                id: 'admin.settings.channelPages.messenger.support',
                defaultMessage: 'Support',
              })}
              onChange={(e) => setTeamName(e.target.value)}
              onBlur={() => persist('teamName', { messenger: { teamName: teamName.trim() } })}
              disabled={isBusy}
            />
            <p className="text-xs text-muted-foreground">
              <FormattedMessage
                id="admin.settings.channelPages.messenger.shownInTheMessenger"
                defaultMessage="Shown in the messenger header. Falls back to the workspace name."
              />
            </p>
          </div>
          <div className="space-y-1.5">
            <Label id="messenger-reply-time">
              <FormattedMessage
                id="admin.settings.channelPages.messenger.usualReplyTime"
                defaultMessage="Usual reply time"
              />
            </Label>
            <div
              role="radiogroup"
              aria-labelledby="messenger-reply-time"
              className="flex flex-wrap gap-1.5"
              onKeyDown={onReplyTimeKeyDown}
            >
              {REPLY_TIME_OPTIONS.map((value) => (
                <button
                  key={value}
                  type="button"
                  role="radio"
                  aria-checked={replyTime === value}
                  // One tab stop: the checked option; arrows move between them.
                  tabIndex={replyTime === value ? 0 : -1}
                  onClick={() => chooseReplyTime(value)}
                  // The checked option stays enabled while saving so focus stays put.
                  disabled={isBusy && replyTime !== value}
                  className={pillClass(replyTime === value)}
                >
                  {intl.formatMessage(
                    {
                      id: 'admin.settings.channelPages.messenger.replyTime',
                      defaultMessage:
                        "{time, select, minutes {In a few minutes} hour {Under an hour} hours {In a few hours} day {Within a day} other {Don't show}}",
                    },
                    { time: value }
                  )}
                </button>
              ))}
            </div>
            <p className="text-xs text-muted-foreground">
              <FormattedMessage
                id="admin.settings.channelPages.messenger.shownToVisitorsIn"
                defaultMessage="Shown to visitors in the messenger."
              />
            </p>
          </div>
          <LanguageTexts
            languages={languages}
            fields={textFields}
            saved={savedTexts}
            onSave={saveTexts}
            onDraft={(language, from) =>
              draftMessengerTextsFn({
                data: { language: language as SupportedLocale, texts: from },
              })
            }
            canAddLanguage
          />
        </div>
      </SettingsCard>

      <SettingsCard
        title={intl.formatMessage({
          id: 'admin.settings.channelPages.messenger.closedConversations',
          defaultMessage: 'Closed conversations',
        })}
      >
        <SettingRows>
          <SettingRow
            label={intl.formatMessage({
              id: 'admin.settings.channelPages.messenger.reopenWhenAVisitor',
              defaultMessage: 'Reopen when a visitor replies',
            })}
            description={intl.formatMessage({
              id: 'admin.settings.channelPages.messenger.offStartsANew',
              defaultMessage: 'Off starts a new conversation instead. Email replies always reopen.',
            })}
            htmlFor="reopen-on-reply"
            control={
              <Switch
                id="reopen-on-reply"
                checked={reopenOnReply}
                onCheckedChange={(checked) => {
                  setReopenOnReply(checked)
                  persist(
                    'reopenOnReply',
                    { messenger: { preventRepliesWhenClosed: !checked } },
                    () => setReopenOnReply(!checked)
                  )
                }}
                disabled={isBusy}
              />
            }
          />
        </SettingRows>
      </SettingsCard>

      <SettingsCard
        title={intl.formatMessage({
          id: 'admin.settings.channelPages.messenger.aiAgent',
          defaultMessage: 'AI agent',
        })}
      >
        <SettingRows>
          <SettingRow
            label={
              assistant?.enabled !== false && assistant?.respond
                ? intl.formatMessage({
                    id: 'admin.settings.channelPages.messenger.agentAnswersFirst',
                    defaultMessage: 'The AI agent answers first',
                  })
                : intl.formatMessage({
                    id: 'admin.settings.channelPages.messenger.agentOff',
                    defaultMessage: 'The AI agent is off',
                  })
            }
            control={
              <Button variant="outline" size="sm" asChild>
                <Link to="/admin/settings/ai/setup">
                  <FormattedMessage
                    id="admin.settings.channelPages.messenger.configure"
                    defaultMessage="Configure"
                  />
                </Link>
              </Button>
            }
          />
        </SettingRows>
      </SettingsCard>
    </SettingsPage>
  )
}
