import { lazy, Suspense, useId, useState, useTransition } from 'react'
import { Radio } from '@base-ui/react/radio'
import { Link, useRouter } from '@tanstack/react-router'
import { useIntl } from 'react-intl'
import { SettingsCard } from '@/components/admin/settings/settings-card'
import { Label } from '@/components/ui/label'
import { Input } from '@/components/ui/input'
import { RadioGroup } from '@/components/ui/radio-group'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { useUpdateWidgetConfig } from '@/lib/client/mutations/settings'
import { TILE_CLASS, TilePicture } from './launcher-tile'
import type { LauncherUpdates, PreviewMoment, ReplyAlerts } from './preview-scene'
import { useLatestSave } from './use-latest-save'

// Its own chunk: only workspaces with the support inbox on show it.
const ReplyAlertsSection = lazy(() =>
  import('./reply-alerts-section').then((m) => ({ default: m.ReplyAlertsSection }))
)

const UPDATE_CARD = {
  outline: 'M26 10h58v28H26z',
  pill: 'M31 15h18v5H31z',
  bars: 'M31 24h46v3H31zM31 30h30v3H31z',
}

/**
 * The launcher on the visitor's site: where it sits, its label and greeting,
 * how a reply shows above it, and whether new updates show as a card above
 * it or a dot on it. Each control brings its moment into the preview, and
 * the others show it closed.
 */
export function LauncherCard({
  config,
  position,
  onPositionChange,
  launcherLabel,
  onLabelChange,
  launcherGreeting,
  onGreetingChange,
  showReplies,
  replyAlerts,
  onReplyAlertsChange,
  showUpdates,
  changelogTabOn,
  updates,
  onUpdatesChange,
  onFocusMoment,
  onClosePreview,
}: {
  config: {
    launcherGreeting?: string
    launcherLabel?: string
    messenger?: { titleAlerts?: boolean }
  }
  position: 'bottom-right' | 'bottom-left'
  onPositionChange: (val: 'bottom-right' | 'bottom-left') => void
  launcherLabel: string
  onLabelChange: (val: string) => void
  launcherGreeting: string
  onGreetingChange: (val: string) => void
  /** The support product is on, so replies can show on the launcher. */
  showReplies: boolean
  replyAlerts: ReplyAlerts
  onReplyAlertsChange: (next: ReplyAlerts) => void
  /** The changelog product is on, so updates can show on the launcher. */
  showUpdates: boolean
  /** The widget shows its Changelog tab, without which no update shows. */
  changelogTabOn: boolean
  updates: LauncherUpdates
  onUpdatesChange: (next: LauncherUpdates) => void
  onFocusMoment: (moment: PreviewMoment) => void
  /** Show the preview closed, for a control with no moment of its own. */
  onClosePreview: () => void
}) {
  const intl = useIntl()
  const router = useRouter()
  const updateWidgetConfig = useUpdateWidgetConfig()
  const [isPending, startTransition] = useTransition()
  // Saves in flight, counted so one finishing does not free the fields while
  // another still runs.
  const [saving, setSaving] = useState(0)
  const isBusy = saving > 0 || isPending
  const updatesNoteId = useId()

  async function save(updates: Parameters<typeof updateWidgetConfig.mutateAsync>[0]) {
    setSaving((n) => n + 1)
    try {
      await updateWidgetConfig.mutateAsync(updates)
      startTransition(() => router.invalidate())
    } finally {
      setSaving((n) => n - 1)
    }
  }

  // Card or Dot never locks, not for its own save nor for a text field saving
  // on blur: the last pick is saved, and a failed save goes back to the last
  // saved choice.
  const saveUpdates = useLatestSave(updates, onUpdatesChange, (next: LauncherUpdates) =>
    save({ changelog: { announceOnLauncher: next === 'card' } })
  )
  function chooseUpdates(next: LauncherUpdates) {
    saveUpdates(next)
    onFocusMoment('update')
  }

  const updatesTitle = intl.formatMessage({
    id: 'settings.widget.launcher.updates.title',
    defaultMessage: 'New updates',
  })
  const updateOptions: { value: LauncherUpdates; title: string }[] = [
    {
      value: 'dot',
      title: intl.formatMessage({
        id: 'settings.widget.launcher.updates.dot',
        defaultMessage: 'Dot',
      }),
    },
    {
      value: 'card',
      title: intl.formatMessage({
        id: 'settings.widget.launcher.updates.card',
        defaultMessage: 'Card',
      }),
    },
  ]

  return (
    <SettingsCard
      title={intl.formatMessage({
        id: 'settings.widget.launcher.title',
        defaultMessage: 'Launcher',
      })}
      description={intl.formatMessage({
        id: 'settings.widget.launcher.description',
        defaultMessage: 'The button on your site and what shows above it.',
      })}
    >
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div className="space-y-2">
          <Label htmlFor="widget-position" className="text-[13px] font-medium">
            {intl.formatMessage({
              id: 'admin.settings.widget.settingsPage.buttonPosition',
              defaultMessage: 'Button position',
            })}
          </Label>
          <Select
            onOpenChange={(open) => open && onClosePreview()}
            value={position}
            onValueChange={(val: 'bottom-right' | 'bottom-left') => {
              onPositionChange(val)
              void save({ position: val })
            }}
            disabled={isBusy}
          >
            <SelectTrigger id="widget-position" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="bottom-right">
                {intl.formatMessage({
                  id: 'admin.settings.widget.settingsPage.bottomRight',
                  defaultMessage: 'Bottom right',
                })}
              </SelectItem>
              <SelectItem value="bottom-left">
                {intl.formatMessage({
                  id: 'admin.settings.widget.settingsPage.bottomLeft',
                  defaultMessage: 'Bottom left',
                })}
              </SelectItem>
            </SelectContent>
          </Select>
        </div>

        <div className="space-y-2">
          <Label htmlFor="launcher-label" className="text-[13px] font-medium">
            {intl.formatMessage({
              id: 'admin.settings.widget.settingsPage.buttonLabel',
              defaultMessage: 'Button label',
            })}
          </Label>
          <Input
            id="launcher-label"
            value={launcherLabel}
            maxLength={60}
            placeholder={intl.formatMessage({
              id: 'admin.settings.widget.settingsPage.eGChatWith',
              defaultMessage: 'e.g. Chat with us',
            })}
            disabled={isBusy}
            onFocus={onClosePreview}
            onChange={(e) => onLabelChange(e.target.value)}
            onBlur={(e) => {
              const value = e.target.value.trim()
              if (value === (config.launcherLabel ?? '')) return
              void save({ launcherLabel: value })
            }}
          />
        </div>
      </div>

      <div className="mt-4 space-y-2">
        <Label htmlFor="launcher-greeting" className="text-[13px] font-medium">
          {intl.formatMessage({
            id: 'admin.settings.widget.settingsPage.launcherGreeting',
            defaultMessage: 'Launcher greeting',
          })}
        </Label>
        <Input
          id="launcher-greeting"
          value={launcherGreeting}
          maxLength={120}
          placeholder={intl.formatMessage({
            id: 'admin.settings.widget.settingsPage.eGNeedA',
            defaultMessage: 'e.g. Need a hand?',
          })}
          disabled={isBusy}
          onFocus={() => onFocusMoment('greeting')}
          onChange={(e) => onGreetingChange(e.target.value)}
          onBlur={(e) => {
            const value = e.target.value.trim()
            if (value === (config.launcherGreeting ?? '')) return
            void save({ launcherGreeting: value })
          }}
        />
        <p className="text-[13px] text-muted-foreground">
          {intl.formatMessage({
            id: 'settings.widget.launcher.greeting.help',
            defaultMessage: 'Shows after a few seconds, not on phones. Leave blank for none.',
          })}
        </p>
      </div>

      {showReplies && (
        <div className="mt-5 border-t border-border/50 pt-5">
          <Suspense fallback={null}>
            <ReplyAlertsSection
              config={config}
              replyAlerts={replyAlerts}
              onReplyAlertsChange={onReplyAlertsChange}
              onPick={() => onFocusMoment('reply')}
            />
          </Suspense>
        </div>
      )}

      {showUpdates && (
        <section className="mt-5 space-y-3 border-t border-border/50 pt-5">
          <div className="flex items-baseline justify-between gap-3">
            <h3 className="text-sm font-medium">{updatesTitle}</h3>
            <Link
              to="/admin/changelog"
              className="rounded-sm text-[13px] text-muted-foreground underline underline-offset-4 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {intl.formatMessage({
                id: 'settings.widget.launcher.updates.perUpdate',
                defaultMessage: 'Choose per update',
              })}
            </Link>
          </div>
          <RadioGroup
            name="launcher-updates"
            aria-label={updatesTitle}
            aria-describedby={changelogTabOn ? undefined : updatesNoteId}
            value={updates}
            onValueChange={(next) => chooseUpdates(next as LauncherUpdates)}
            disabled={!changelogTabOn}
            className="grid-cols-3 gap-2.5"
          >
            {updateOptions.map((option) => (
              <Radio.Root
                key={option.value}
                value={option.value}
                className={TILE_CLASS}
                // Picking the chosen style again still shows it in the preview.
                onClick={changelogTabOn ? () => onFocusMoment('update') : undefined}
              >
                <TilePicture card={option.value === 'card' ? UPDATE_CARD : undefined} />
                {option.title}
              </Radio.Root>
            ))}
          </RadioGroup>
          {!changelogTabOn ? (
            <p id={updatesNoteId} className="text-[13px] text-muted-foreground">
              {intl.formatMessage({
                id: 'settings.widget.launcher.updates.changelogOff',
                defaultMessage: 'Turn on the Changelog tab to use this.',
              })}
            </p>
          ) : (
            updates === 'card' && (
              <p className="text-[13px] text-muted-foreground">
                {intl.formatMessage({
                  id: 'settings.widget.launcher.updates.rule',
                  defaultMessage:
                    "Shows for updates published after a visitor's first visit, until they open or dismiss it.",
                })}
              </p>
            )
          )}
        </section>
      )}
    </SettingsCard>
  )
}
