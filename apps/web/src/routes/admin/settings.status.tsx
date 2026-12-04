import { warmQuery } from '@/lib/client/queries/warm-query'
import { useState } from 'react'
import { assertSettingsPageAccess } from '@/lib/shared/settings-page-access'
import { createFileRoute, redirect } from '@tanstack/react-router'
import { useMutation, useQueryClient, useSuspenseQuery } from '@tanstack/react-query'
import { SettingsPage } from '@/components/admin/settings/settings-page'
import { AUTOSAVE } from '@/lib/client/autosave'
import { StatusGeneralCard } from '@/components/admin/settings/status/status-general-card'
import { StatusVisibilityCard } from '@/components/admin/settings/status/status-visibility-card'
import { StatusNotificationsCard } from '@/components/admin/settings/status/status-notifications-card'
import { StatusMessengerCard } from '@/components/admin/settings/status/status-messenger-card'
import { StatusDangerCard } from '@/components/admin/settings/status/status-danger-card'
import { StatusBadgesCard } from '@/components/admin/settings/status/status-badges-card'
import { SectionDomainSettingsCard } from '@/components/admin/settings/section-domain-card'
import { updateStatusSettingsFn } from '@/lib/server/functions/status'
import { statusSettingsQueries } from '@/lib/client/queries/status'
import { useDebouncedSave } from '@/lib/client/hooks/use-debounced-save'
import { DEFAULT_STATUS_SETTINGS, type StatusSettings } from '@/lib/shared/status-settings'
import { isProductEnabled } from '@/lib/shared/types/settings'
import { adminPageHead } from '@/lib/client/admin-head'
import { seedAdminAreas } from '@/lib/shared/i18n'

export const Route = createFileRoute('/admin/settings/status')({
  head: adminPageHead('Status settings'),
  beforeLoad: ({ context }) => {
    if (!isProductEnabled(context.settings?.featureFlags, 'status')) {
      throw redirect({ to: '/admin/settings/general' })
    }
  },
  loader: async ({ context }) => {
    assertSettingsPageAccess(context.permissions, '/admin/settings/status')
    // Loaded here, not imported above, so they stay out of every page's script.
    const [{ surfaceSenderQuery }, { statusSettingsQueries: settingsQueries }] = await Promise.all([
      import('@/lib/client/queries/channel-accounts'),
      import('@/lib/client/queries/status'),
    ])
    await Promise.all([
      context.queryClient.ensureQueryData(settingsQueries.get()),
      // The Notifications card's "Sent from" line, so it renders from the document.
      warmQuery(context.queryClient, surfaceSenderQuery('status')),
    ])
    return seedAdminAreas(context.personLocale, 'adminChannelSettings', 'adminDomainSettings')
  },
  component: StatusSettingsPage,
})

function StatusSettingsPage() {
  const queryClient = useQueryClient()
  const { data } = useSuspenseQuery(statusSettingsQueries.get())
  const [settings, setSettings] = useState<StatusSettings>(data ?? DEFAULT_STATUS_SETTINGS)

  // Text fields save debounced (a save per keystroke hammers the server);
  // switches/radios save immediately. Pending text is preserved across a
  // save response so an in-flight result can't clobber newer keystrokes.
  const mutation = useMutation({
    meta: AUTOSAVE,
    mutationFn: (patch: Partial<StatusSettings>) => updateStatusSettingsFn({ data: patch }),
    onSuccess: (saved) => {
      setSettings((prev) =>
        textSave.hasPending() ? { ...saved, pageDescription: prev.pageDescription } : saved
      )
      queryClient.setQueryData(statusSettingsQueries.get().queryKey, saved)
    },
  })

  const { mutate } = mutation
  const textSave = useDebouncedSave<Partial<StatusSettings>>(mutate, 600)

  function onChange(patch: Partial<StatusSettings>) {
    setSettings((prev) => ({ ...prev, ...patch }))
    if ('pageDescription' in patch) {
      textSave.queue(patch)
    } else {
      mutation.mutate(patch)
    }
  }

  return (
    <SettingsPage page="/admin/settings/status">
      <StatusGeneralCard settings={settings} onChange={onChange} onFlushText={textSave.flush} />
      <SectionDomainSettingsCard section="status" />
      <StatusVisibilityCard settings={settings} onChange={onChange} disabled={mutation.isPending} />
      <StatusMessengerCard settings={settings} onChange={onChange} disabled={mutation.isPending} />
      <StatusNotificationsCard
        settings={settings}
        onChange={onChange}
        disabled={mutation.isPending}
      />
      <StatusBadgesCard />
      <StatusDangerCard />
    </SettingsPage>
  )
}
