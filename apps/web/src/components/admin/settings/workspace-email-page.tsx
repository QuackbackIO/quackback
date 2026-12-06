import { Suspense, lazy, useEffect } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { defineMessages, useIntl } from 'react-intl'
import { SettingsPage, FORM_WIDTH_CLASS } from '@/components/admin/settings/settings-page'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { EmailsTab } from '@/components/admin/settings/email/emails-tab'
import { oldSenderLinkTarget, type EmailSettingsTab } from '@/lib/shared/email-settings-tabs'

/** The Sender tab's cards load only when it is open. */
const SenderTab = lazy(() =>
  import('@/components/admin/settings/email/sender-tab').then((module) => ({
    default: module.SenderTab,
  }))
)

const messages = defineMessages({
  emails: { id: 'admin.settings.workspace.emailPage.emailsTab', defaultMessage: 'Emails' },
  sender: { id: 'admin.settings.workspace.emailPage.senderTab', defaultMessage: 'Sender' },
  senderDescription: {
    id: 'admin.settings.workspace.emailPage.senderDescription',
    defaultMessage: 'The addresses your email comes from, and which one each kind of email uses.',
  },
})

/**
 * Settings → Email: which emails the workspace sends (Emails) and the
 * addresses they come from (Sender). The tab is in the URL (`?tab=`).
 */
export function WorkspaceEmailPage({
  tab,
  requestedTab,
  tabs,
}: {
  tab: EmailSettingsTab
  /** The tab the link named, if any (`?tab=`), before falling back to the first. */
  requestedTab: string | undefined
  tabs: readonly EmailSettingsTab[]
}) {
  const intl = useIntl()
  const navigate = useNavigate()

  // An old link to the Send from card (`#send-from`, no tab) opens the Sender
  // tab. The hash never reaches the server, so this waits for the browser.
  useEffect(() => {
    const anchor = oldSenderLinkTarget(requestedTab, window.location.hash, tabs)
    if (anchor) {
      void navigate({
        to: '/admin/settings/email',
        search: { tab: 'sender' },
        hash: anchor,
        replace: true,
      })
    }
    // Only on arrival: a later tab change is the viewer's own.
  }, [])

  return (
    <SettingsPage
      page="/admin/settings/email"
      width={tab === 'emails' ? 'wide' : 'form'}
      description={tab === 'sender' ? intl.formatMessage(messages.senderDescription) : undefined}
    >
      <Tabs
        value={tab}
        onValueChange={(next) => {
          void navigate({
            to: '/admin/settings/email',
            search: (prev) => ({ ...prev, tab: next as EmailSettingsTab }),
            replace: true,
          })
        }}
        variant="line"
        className="space-y-6"
      >
        {tabs.length > 1 && (
          <TabsList className={FORM_WIDTH_CLASS}>
            <TabsTrigger value="emails">{intl.formatMessage(messages.emails)}</TabsTrigger>
            <TabsTrigger value="sender">{intl.formatMessage(messages.sender)}</TabsTrigger>
          </TabsList>
        )}
        <TabsContent value="emails">
          <EmailsTab />
        </TabsContent>
        {tabs.includes('sender') && (
          <TabsContent value="sender">
            <Suspense fallback={null}>{tab === 'sender' && <SenderTab />}</Suspense>
          </TabsContent>
        )}
      </Tabs>
    </SettingsPage>
  )
}
