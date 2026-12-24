import { useState, useTransition } from 'react'
import { Radio } from '@base-ui/react/radio'
import { useRouter } from '@tanstack/react-router'
import { useIntl, type MessageDescriptor } from 'react-intl'
import { SettingRow, SettingRows } from '@/components/admin/settings/setting-row'
import { RadioGroup } from '@/components/ui/radio-group'
import { Switch } from '@/components/ui/switch'
import { useUpdateWidgetConfig } from '@/lib/client/mutations/settings'
import { TILE_CLASS, TilePicture } from './launcher-tile'
import type { ReplyAlerts } from './preview-scene'
import { useLatestSave } from './use-latest-save'

const OPTIONS: {
  value: ReplyAlerts
  title: MessageDescriptor
  card?: { outline: string; bars: string }
}[] = [
  {
    value: 'badge',
    title: { id: 'admin.settings.widget.replyAlertsCard.badgeOnly', defaultMessage: 'Badge only' },
  },
  {
    value: 'preview',
    title: { id: 'admin.settings.widget.replyAlertsCard.preview', defaultMessage: 'Preview' },
    card: { outline: 'M26 10h58v28H26z', bars: 'M31 15h46v3H31zM31 21h30v3H31zM31 29h48v5H31z' },
  },
  {
    value: 'full',
    title: {
      id: 'admin.settings.widget.replyAlertsCard.fullMessage',
      defaultMessage: 'Full message',
    },
    card: {
      outline: 'M26 2h58v40H26z',
      bars: 'M31 7h46v3H31zM31 13h46v3H31zM31 19h46v3H31zM31 25h30v3H31zM31 33h48v5H31z',
    },
  },
]

/**
 * The Launcher card's Replies part: how an unread reply shows to a visitor
 * while the widget is closed, and whether it flashes in the host page's tab
 * title. The style is the page's, so the preview can show it. Both stay
 * usable while saving: a pick shows at once, the last pick is what is saved,
 * and a failed save goes back to the last saved value.
 */
export function ReplyAlertsSection({
  config,
  replyAlerts,
  onReplyAlertsChange,
  onPick,
}: {
  config: { messenger?: { titleAlerts?: boolean } }
  replyAlerts: ReplyAlerts
  onReplyAlertsChange: (next: ReplyAlerts) => void
  /** A style was picked: the preview shows a reply. */
  onPick: () => void
}) {
  const intl = useIntl()
  const router = useRouter()
  const updateWidgetConfig = useUpdateWidgetConfig()
  const [, startTransition] = useTransition()
  const [titleAlerts, setTitleAlerts] = useState(config.messenger?.titleAlerts === true)
  const title = intl.formatMessage({
    id: 'settings.widget.launcher.replies.title',
    defaultMessage: 'Replies',
  })

  async function save(messenger: { replyAlerts: ReplyAlerts } | { titleAlerts: boolean }) {
    await updateWidgetConfig.mutateAsync({ messenger })
    startTransition(() => router.invalidate())
  }

  const saveStyle = useLatestSave(replyAlerts, onReplyAlertsChange, (replyAlerts: ReplyAlerts) =>
    save({ replyAlerts })
  )
  const saveTitle = useLatestSave(titleAlerts, setTitleAlerts, (titleAlerts: boolean) =>
    save({ titleAlerts })
  )

  function chooseStyle(next: ReplyAlerts) {
    saveStyle(next)
    onPick()
  }

  return (
    <section className="space-y-3">
      <div>
        <h3 className="text-sm font-medium">{title}</h3>
        <p className="text-[13px] text-muted-foreground">
          {intl.formatMessage({
            id: 'settings.widget.launcher.replies.description',
            defaultMessage: 'How a new reply shows while the widget is closed.',
          })}
        </p>
      </div>
      <RadioGroup
        name="reply-alerts"
        aria-label={title}
        value={replyAlerts}
        onValueChange={(next) => chooseStyle(next as ReplyAlerts)}
        className="grid-cols-3 gap-2.5"
      >
        {OPTIONS.map((option) => (
          <Radio.Root
            key={option.value}
            value={option.value}
            className={TILE_CLASS}
            // Picking the chosen style again still shows it in the preview.
            onClick={onPick}
          >
            <TilePicture card={option.card} />
            {intl.formatMessage(option.title)}
          </Radio.Root>
        ))}
      </RadioGroup>

      <SettingRows>
        <SettingRow
          label={intl.formatMessage({
            id: 'admin.settings.widget.replyAlertsCard.showRepliesInThe',
            defaultMessage: 'Show replies in the tab title',
          })}
          description={intl.formatMessage({
            id: 'admin.settings.widget.replyAlertsCard.alexRepliedWhileThe',
            defaultMessage: '"Alex replied" while the visitor is on another tab.',
          })}
          htmlFor="widget-title-alerts"
          control={
            <Switch id="widget-title-alerts" checked={titleAlerts} onCheckedChange={saveTitle} />
          }
        />
      </SettingRows>
    </section>
  )
}
