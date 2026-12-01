/** Autosaving Settings > Changelog, whose email switch the Emails tab also shows. */
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { AUTOSAVE } from '@/lib/client/autosave'
import { changelogSettingsQueries } from '@/lib/client/queries/changelog'
import { updateChangelogSettingsFn } from '@/lib/server/functions/settings'
import { settingsQueries } from '@/lib/client/queries/settings'
import type { ChangelogSettings } from '@/lib/shared/changelog-settings'

export function useUpdateChangelogSettings(onSaved?: (saved: ChangelogSettings) => void) {
  const queryClient = useQueryClient()
  return useMutation({
    meta: AUTOSAVE,
    mutationFn: (patch: Partial<ChangelogSettings>) => updateChangelogSettingsFn({ data: patch }),
    onSuccess: (saved?: ChangelogSettings) => {
      if (saved) {
        onSaved?.(saved)
        queryClient.setQueryData(changelogSettingsQueries.get().queryKey, saved)
      }
      // "Send changelog emails" is the Emails tab's New changelog entry switch.
      return queryClient.invalidateQueries({ queryKey: settingsQueries.emailSwitchesKey })
    },
  })
}
