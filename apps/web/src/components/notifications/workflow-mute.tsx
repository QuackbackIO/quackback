import { useState } from 'react'
import { useMutation } from '@tanstack/react-query'
import { useIntl } from 'react-intl'
import { Button } from '@/components/ui/button'
import { AUTOSAVE } from '@/lib/client/autosave'

export default function WorkflowMute({ id, muted }: { id: string; muted: boolean }) {
  const intl = useIntl()
  const [off, setOff] = useState(muted)
  const save = useMutation({
    meta: AUTOSAVE,
    mutationFn: async (mute: boolean) => {
      const { getNotificationPreferencesFn, updateNotificationPreferencesFn } =
        await import('@/lib/server/functions/user')
      const matrix = { ...(await getNotificationPreferencesFn()).matrix }
      matrix['workflow.' + id] = { inApp: !mute, email: !mute }
      await updateNotificationPreferencesFn({ data: { matrix } })
    },
    onSuccess: (_, mute) => setOff(mute),
  })
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      disabled={save.isPending}
      className="mb-1 ms-12 text-xs text-muted-foreground"
      onClick={() => save.mutate(!off)}
    >
      {off
        ? intl.formatMessage({
            id: 'admin.shell.notifications.unmuteWorkflow',
            defaultMessage: 'Unmute workflow',
          })
        : intl.formatMessage({
            id: 'admin.shell.notifications.muteWorkflow',
            defaultMessage: 'Mute workflow',
          })}
    </Button>
  )
}
