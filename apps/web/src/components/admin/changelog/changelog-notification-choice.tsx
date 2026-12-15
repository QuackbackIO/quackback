import { BellIcon } from '@heroicons/react/24/outline'
import { useId } from 'react'
import { FormattedMessage } from 'react-intl'
import { Checkbox } from '@/components/ui/checkbox'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { CHANGELOG_NOTIFICATION_LABELS } from './changelog-status-labels'

interface Props {
  notify: boolean | null
  review: boolean
  emailsDisabled: boolean
  onChange: (notify: boolean) => void
}

export function ChangelogNotificationChoice({ notify, review, emailsDisabled, onChange }: Props) {
  const labelId = useId()
  const channelsId = useId()
  const label = (
    <span className="flex min-w-0 items-start gap-2 text-sm text-muted-foreground">
      <BellIcon className="mt-0.5 size-4 shrink-0" />
      <span>
        <span id={labelId}>
          <FormattedMessage
            id="admin.changelog.sidebar.notifySubscribers"
            defaultMessage="Notify subscribers"
          />
        </span>
        <span id={channelsId} className="block text-xs">
          {!emailsDisabled && (
            <>
              <FormattedMessage id="admin.changelog.sidebar.email" defaultMessage="Email" />
              {' · '}
            </>
          )}
          <FormattedMessage id="admin.changelog.sidebar.inApp" defaultMessage="In-app" />
        </span>
      </span>
    </span>
  )

  // An unresolved schedule has no default. Let the editor explicitly opt in
  // or keep it quiet without having to toggle through the opposite choice.
  if (review) {
    return (
      <RadioGroup
        aria-labelledby={`${labelId}-held`}
        value={notify === null ? null : notify ? 'send' : 'quiet'}
        onValueChange={(choice) => onChange(choice === 'send')}
      >
        <span id={`${labelId}-held`} className="text-sm text-amber-700 dark:text-amber-400">
          <FormattedMessage {...CHANGELOG_NOTIFICATION_LABELS.held} />
        </span>
        <label className="flex cursor-pointer items-center justify-between gap-2 text-sm text-muted-foreground">
          <FormattedMessage id="admin.changelog.sidebar.dontNotify" defaultMessage="Don't notify" />
          <RadioGroupItem value="quiet" />
        </label>
        <label className="flex cursor-pointer items-center justify-between gap-2">
          {label}
          <RadioGroupItem value="send" aria-labelledby={labelId} aria-describedby={channelsId} />
        </label>
      </RadioGroup>
    )
  }

  return (
    <label className="flex cursor-pointer items-center justify-between gap-2">
      {label}
      <Checkbox
        data-in-label
        aria-labelledby={labelId}
        aria-describedby={channelsId}
        checked={notify === true}
        onCheckedChange={onChange}
      />
    </label>
  )
}
