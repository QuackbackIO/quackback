import { Suspense, lazy, useEffect } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { SettingsPage, FORM_WIDTH_CLASS } from '@/components/admin/settings/settings-page'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { EmailsTab } from '@/components/admin/settings/email/emails-tab'
import { isOldSenderLink, type EmailSettingsTab } from '@/lib/shared/email-settings-tabs'

/** The Sender tab's cards load only when it is open. */
const SenderTab = lazy(() =>
  import('@/components/admin/settings/email/sender-tab').then((module) => ({
    default: module.SenderTab,
  }))
)

// Admin settings copy is English only, kept here rather than in the catalogues.
const messages = {
  emails: 'Emails',
  sender: 'Sender',
  emailsDescription: 'Turn an email off to stop it for everyone. In-app notices still arrive.',
  senderDescription: 'The addresses your email comes from, and which one each kind of email uses.',
}

/**
 * Settings → Email: which emails the workspace sends (Emails) and the
 * addresses they come from (Sender). The tab is in the URL (`?tab=`).
 */
export function WorkspaceEmailPage({
  tab,
  tabs,
}: {
  tab: EmailSettingsTab
  tabs: readonly EmailSettingsTab[]
}) {
  const navigate = useNavigate()

  // An old link to the Send from card (`#send-from`, no tab) opens the Sender
  // tab. The hash never reaches the server, so this waits for the browser.
  useEffect(() => {
    const hash = window.location.hash
    if (tabs.includes('sender') && isOldSenderLink(undefined, hash) && tab !== 'sender') {
      void navigate({
        to: '/admin/settings/email',
        search: { tab: 'sender' },
        hash: hash.replace(/^#/, ''),
        replace: true,
      })
    }
    // Only on arrival: a later tab change is the viewer's own.
  }, [])

  return (
    <SettingsPage
      page="/admin/settings/email"
      width={tab === 'emails' ? 'wide' : 'form'}
      description={tab === 'emails' ? messages.emailsDescription : messages.senderDescription}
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
            <TabsTrigger value="emails">{messages.emails}</TabsTrigger>
            <TabsTrigger value="sender">{messages.sender}</TabsTrigger>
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
