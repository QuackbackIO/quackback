import { useId } from 'react'
import { useIntl } from 'react-intl'
import { Switch } from '@/components/ui/switch'
import { SettingRow } from '@/components/admin/settings/setting-row'
import type { TriggerSettingsDraft } from '../use-workflow-builder'

const M = {
  label: {
    id: 'admin.automation.builder.trigger.translateMessages',
    defaultMessage: "Translate messages into the customer's language",
  },
  hint: {
    id: 'admin.automation.builder.trigger.translateMessagesHint',
    defaultMessage: 'AI translates messages and buttons. Teammates can still read the original.',
  },
} as const

/** The workflow's "translate messages" switch (triggerSettings.autoTranslate). */
export function TranslateMessagesField({
  triggerSettings,
  onChangeTriggerSettings,
}: {
  triggerSettings: TriggerSettingsDraft
  onChangeTriggerSettings: (v: TriggerSettingsDraft) => void
}) {
  const intl = useIntl()
  const id = useId()
  const label = intl.formatMessage(M.label)
  const toggle = (on: boolean) => {
    const { autoTranslate: _off, ...rest } = triggerSettings
    onChangeTriggerSettings(on ? { ...rest, autoTranslate: true } : rest)
  }
  return (
    <SettingRow
      label={label}
      description={intl.formatMessage(M.hint)}
      htmlFor={id}
      className="py-2"
      control={
        <Switch
          id={id}
          aria-label={label}
          checked={triggerSettings.autoTranslate === true}
          onCheckedChange={toggle}
        />
      }
    />
  )
}
