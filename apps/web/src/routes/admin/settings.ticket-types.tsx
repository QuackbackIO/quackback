import { FormattedMessage, useIntl } from 'react-intl'
import { createFileRoute, redirect } from '@tanstack/react-router'
import { assertSettingsPageAccess } from '@/lib/shared/settings-page-access'
import { useState } from 'react'
import { SettingsPage } from '@/components/admin/settings/settings-page'
import { NewButton } from '@/components/shared/new-button'
import { TicketTypesManager } from '@/components/admin/settings/tickets/ticket-types-manager'
import { ticketTypesQuery } from '@/components/admin/settings/tickets/queries'
import { adminPageHead } from '@/lib/client/admin-head'
import { seedAdminAreas } from '@/lib/shared/i18n'

export const Route = createFileRoute('/admin/settings/ticket-types')({
  head: adminPageHead('Ticket types settings'),
  beforeLoad: ({ context }) => {
    if (!context.settings?.featureFlags?.supportTickets) {
      throw redirect({ to: '/admin/settings/general' })
    }
  },
  loader: async ({ context }) => {
    assertSettingsPageAccess(context.permissions, '/admin/settings/ticket-types')
    await context.queryClient.ensureQueryData(ticketTypesQuery)
    return seedAdminAreas(context.personLocale, 'adminTicketSettings')
  },
  component: TicketTypesPage,
})

function TicketTypesPage() {
  const [creating, setCreating] = useState(false)
  const intl = useIntl()
  return (
    <SettingsPage
      page="/admin/settings/ticket-types"
      description={intl.formatMessage({
        id: 'admin.settings.tickets.types.pageDescription',
        defaultMessage: 'The fields a ticket captures.',
      })}
      actions={
        <NewButton noun="type" onClick={() => setCreating(true)}>
          <FormattedMessage id="admin.settings.tickets.types.newType" defaultMessage="New type" />
        </NewButton>
      }
    >
      <TicketTypesManager creating={creating} onCreatingChange={setCreating} />
    </SettingsPage>
  )
}
