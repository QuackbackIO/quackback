import { createFileRoute, redirect } from '@tanstack/react-router'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { EMAIL_SENDING_PERMISSION } from '@/lib/shared/email-sending-permissions'
import { assertSettingsPageAccess } from '@/lib/shared/settings-page-access'
import { isProductEnabled } from '@/lib/shared/types/settings'
import { settingsQueries } from '@/lib/client/queries/settings'
import { EmailChannelPage } from '@/components/admin/settings/email-channel-page'
import { readBatch } from '@/lib/client/queries/read-batch'
import { warmQuery } from '@/lib/client/queries/warm-query'
import { adminPageHead } from '@/lib/client/admin-head'
import { seedAdminAreas } from '@/lib/shared/i18n'

export const Route = createFileRoute('/admin/settings/channels_/email')({
  head: adminPageHead('Email channel settings'),
  beforeLoad: ({ context }) => {
    if (!isProductEnabled(context.settings?.featureFlags, 'support')) {
      // Sending addresses used to live here, and old links still point here.
      throw redirect(
        context.permissions?.includes(EMAIL_SENDING_PERMISSION)
          ? { to: '/admin/settings/email', search: { tab: 'sender' } }
          : { to: '/admin/settings/general' }
      )
    }
  },
  loader: async ({ context }) => {
    const { permissions, queryClient } = context
    assertSettingsPageAccess(permissions, '/admin/settings/channels/email')
    const [{ channelSettingsQueries: channels }, { emailChannelConfigQuery }] = await Promise.all([
      import('@/lib/client/queries/channel-settings'),
      import('@/lib/client/queries/channel-accounts'),
    ])
    // Every card's read is warmed with the page so it renders complete from
    // the document. A miss leaves a card to its own fetch, as before. The
    // spam filter cards' read needs settings.manage, which this page does
    // not, so those cards show only for a viewer with it.
    const ensure = readBatch(queryClient)
    await Promise.all([
      permissions?.includes(PERMISSIONS.SETTINGS_MANAGE)
        ? ensure(settingsQueries.spamFilterConfig())
        : undefined,
      warmQuery(ensure, emailChannelConfigQuery()),
      warmQuery(ensure, channels.emailAutoAck()),
      warmQuery(ensure, channels.emailActivity()),
    ])
    return seedAdminAreas(context.personLocale, 'adminChannelSettings', 'adminDomainSettings')
  },
  component: EmailChannelPage,
})
