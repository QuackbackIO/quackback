import { z } from 'zod'
import { useIntl } from 'react-intl'
import { assertSettingsPageAccess } from '@/lib/shared/settings-page-access'
import { createFileRoute, useNavigate, redirect } from '@tanstack/react-router'
import { isProductEnabled } from '@/lib/shared/types/settings'
import { conversationAttributeQueries } from '@/lib/client/queries/conversation-attributes'
import { SettingsPage } from '@/components/admin/settings/settings-page'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { ConversationAttributesList } from '@/components/admin/settings/conversation-data/conversation-attributes-list'
import { ConversationTagsManager } from '@/components/admin/settings/conversation-data/conversation-tags-manager'
import { adminPageHead } from '@/lib/client/admin-head'
import { seedAdminAreas } from '@/lib/shared/i18n'

const searchSchema = z.object({
  tab: z.enum(['attributes', 'tags']).optional(),
})
type ConversationDataTab = 'attributes' | 'tags'

export const Route = createFileRoute('/admin/settings/conversation-data')({
  head: adminPageHead('Conversation data settings'),
  validateSearch: searchSchema,
  beforeLoad: ({ context }) => {
    if (!isProductEnabled(context.settings?.featureFlags, 'support')) {
      throw redirect({ to: '/admin/settings/general' })
    }
  },
  loader: async ({ context }) => {
    assertSettingsPageAccess(context.permissions, '/admin/settings/conversation-data')
    await context.queryClient.ensureQueryData(conversationAttributeQueries.registry())
    return seedAdminAreas(context.personLocale, 'adminDataFieldSettings')
  },
  component: ConversationDataPage,
})

function ConversationDataPage() {
  const intl = useIntl()
  const search = Route.useSearch()
  const tab: ConversationDataTab = search.tab ?? 'attributes'
  const navigate = useNavigate()

  return (
    <SettingsPage page="/admin/settings/conversation-data">
      <Tabs
        value={tab}
        onValueChange={(next) => {
          // Callback form preserves any other search params on the URL.
          void navigate({
            to: '/admin/settings/conversation-data',
            search: (prev) => ({ ...prev, tab: next as ConversationDataTab }),
            replace: true,
          })
        }}
        variant="line"
        className="space-y-6"
      >
        <TabsList>
          <TabsTrigger value="attributes">
            {intl.formatMessage({
              id: 'admin.settings.dataFields.attributeList.title',
              defaultMessage: 'Attributes',
            })}
          </TabsTrigger>
          <TabsTrigger value="tags">
            {intl.formatMessage({
              id: 'admin.settings.dataFields.tags.title',
              defaultMessage: 'Tags',
            })}
          </TabsTrigger>
        </TabsList>
        <TabsContent value="attributes" className="space-y-6">
          <ConversationAttributesList />
        </TabsContent>
        <TabsContent value="tags" className="space-y-6">
          <ConversationTagsManager />
        </TabsContent>
      </Tabs>
    </SettingsPage>
  )
}
