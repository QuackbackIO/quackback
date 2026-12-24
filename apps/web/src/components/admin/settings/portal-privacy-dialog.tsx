import { FormattedMessage, useIntl, type MessageDescriptor } from 'react-intl'
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogHeader,
  AlertDialogFooter,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogCancel,
  AlertDialogAction,
} from '@/components/ui/alert-dialog'
import { buttonVariants } from '@/components/ui/button'
import { cn } from '@/lib/shared/utils'

interface PortalPrivacyDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  onConfirm: () => void
}

const PRIVATE_CONSEQUENCES: { heading: MessageDescriptor; body: MessageDescriptor }[] = [
  {
    heading: {
      id: 'admin.settings.workspace.portalPrivacyDialog.visitorsHeading',
      defaultMessage: 'Public visitors lose access.',
    },
    body: {
      id: 'admin.settings.workspace.portalPrivacyDialog.visitorsBody',
      defaultMessage:
        'Anyone who could view the portal without an account will no longer be able to. Your team is not affected.',
    },
  },
  {
    heading: {
      id: 'admin.settings.workspace.portalPrivacyDialog.searchHeading',
      defaultMessage: 'Search engines stop indexing it.',
    },
    body: {
      id: 'admin.settings.workspace.portalPrivacyDialog.searchBody',
      defaultMessage:
        'A private portal is removed from search results, and pages that are already indexed will drop over time.',
    },
  },
  {
    heading: {
      id: 'admin.settings.workspace.portalPrivacyDialog.accessHeading',
      defaultMessage: 'You must grant access.',
    },
    body: {
      id: 'admin.settings.workspace.portalPrivacyDialog.accessBody',
      defaultMessage:
        'Configure who can get in, such as allowed email domains, or external users will not be able to reach the portal.',
    },
  },
  {
    heading: {
      id: 'admin.settings.workspace.portalPrivacyDialog.widgetsHeading',
      defaultMessage: 'Embedded widgets may be affected.',
    },
    body: {
      id: 'admin.settings.workspace.portalPrivacyDialog.widgetsBody',
      defaultMessage: 'Widgets and embeds may stop working for visitors who are not signed in.',
    },
  },
]

export function PortalPrivacyDialog({ open, onOpenChange, onConfirm }: PortalPrivacyDialogProps) {
  const intl = useIntl()
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            <FormattedMessage
              id="admin.settings.workspace.portalPrivacyDialog.makeThisPortalPrivate"
              defaultMessage="Make this portal private?"
            />
          </AlertDialogTitle>
          <AlertDialogDescription asChild>
            <div className="space-y-3">
              <p>
                <FormattedMessage
                  id="admin.settings.workspace.portalPrivacyDialog.switchingToPrivateHas"
                  defaultMessage="Switching to private has the following effects:"
                />
              </p>
              <ul className="space-y-2">
                {PRIVATE_CONSEQUENCES.map(({ heading, body }) => (
                  <li key={heading.id} className="text-sm">
                    <span className="font-medium text-foreground">
                      {intl.formatMessage(heading)}
                    </span>{' '}
                    <span className="text-muted-foreground">{intl.formatMessage(body)}</span>
                  </li>
                ))}
              </ul>
            </div>
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>
            <FormattedMessage
              id="admin.settings.workspace.portalPrivacyDialog.cancel"
              defaultMessage="Cancel"
            />
          </AlertDialogCancel>
          <AlertDialogAction
            className={cn(buttonVariants({ variant: 'destructive' }))}
            onClick={onConfirm}
          >
            <FormattedMessage
              id="admin.settings.workspace.portalPrivacyDialog.makePrivate"
              defaultMessage="Make private"
            />
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
