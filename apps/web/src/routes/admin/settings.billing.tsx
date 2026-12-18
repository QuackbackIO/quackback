import { FormattedMessage, useIntl } from 'react-intl'
import { useCallback, useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { createFileRoute } from '@tanstack/react-router'
import { XMarkIcon } from '@heroicons/react/24/solid'
import { assertSettingsPageAccess } from '@/lib/shared/settings-page-access'
import { SettingsPage } from '@/components/admin/settings/settings-page'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { BillingSettings } from '@/components/admin/settings/billing/billing-settings'
import { billingQueries } from '@/lib/client/queries/billing'
import {
  billingErrorText,
  checkoutSuccessText,
} from '@/components/admin/settings/billing/billing-words'
import { cn } from '@/lib/shared/utils'
import { useResumedFlash } from '@/components/admin/settings/billing/use-resumed-flash'
import { useBillingEnabled } from '@/lib/client/hooks/use-root-context'
import { adminPageHead } from '@/lib/client/admin-head'
import { seedAdminAreas } from '@/lib/shared/i18n'

/**
 * Plan & billing.
 *
 * Gated on `billing.manage`, the permission the RBAC catalogue has carried
 * for this purpose since custom roles shipped. Owner holds it, Admin does
 * not. A valid control-plane projection is also required; self-hosted
 * workspaces therefore have no navigation item or commercial dependency.
 */
export const Route = createFileRoute('/admin/settings/billing')({
  head: adminPageHead('Billing settings'),
  validateSearch: (search: Record<string, unknown>) => ({
    checkout:
      search.checkout === 'success' ||
      search.checkout === 'resumed' ||
      search.checkout === 'cancelled'
        ? search.checkout
        : undefined,
    billing_error: typeof search.billing_error === 'string' ? search.billing_error : undefined,
  }),
  loaderDeps: ({ search }) => ({ checkout: search.checkout }),
  loader: async ({ context, deps }) => {
    assertSettingsPageAccess(context.permissions, '/admin/settings/billing')
    if (deps.checkout === 'success' || deps.checkout === 'resumed') {
      await context.queryClient.invalidateQueries({ queryKey: billingQueries.all })
    }
    await Promise.all([
      context.queryClient.ensureQueryData(billingQueries.overview()),
      context.queryClient.ensureQueryData(billingQueries.catalogue()).catch(() => null),
      context.queryClient.ensureQueryData(billingQueries.invoices()).catch(() => null),
      context.queryClient.ensureQueryData(billingQueries.usage()).catch(() => []),
    ])
    return seedAdminAreas(context.personLocale, 'adminWorkspaceSettings')
  },
  component: BillingPage,
})

function clearBillingFlash() {
  return { checkout: undefined, billing_error: undefined }
}

function BillingPage() {
  const intl = useIntl()
  const billingEnabled = useBillingEnabled()
  const search = Route.useSearch()
  const navigate = Route.useNavigate()

  useEffect(() => {
    if (search.checkout === 'cancelled') {
      void navigate({ search: clearBillingFlash, replace: true })
    }
  }, [search.checkout, navigate])

  const clearSearch = useCallback(() => {
    void navigate({ search: clearBillingFlash, replace: true })
  }, [navigate])
  const resumedFlash = useResumedFlash(search.checkout, clearSearch)

  return (
    <SettingsPage page="/admin/settings/billing" width="wide">
      {search.checkout === 'success' ? (
        <CheckoutSuccessFlash
          onDismiss={() => navigate({ search: clearBillingFlash, replace: true })}
        />
      ) : null}
      {resumedFlash.resumed ? (
        <BillingFlash
          tone="success"
          title={intl.formatMessage({
            id: 'admin.settings.workspace.billing.resumedTitle',
            defaultMessage: 'Plan resumed',
          })}
          body={intl.formatMessage({
            id: 'admin.settings.workspace.billing.resumedBody',
            defaultMessage: 'Your plan no longer ends. It renews as usual.',
          })}
          onDismiss={resumedFlash.dismiss}
        />
      ) : null}
      {search.billing_error ? (
        <BillingFlash
          tone="error"
          title={intl.formatMessage({
            id: 'admin.settings.workspace.billing.couldnTUpdateBilling',
            defaultMessage: 'Couldn’t update billing',
          })}
          body={billingErrorText(intl, search.billing_error)}
          onDismiss={() => navigate({ search: clearBillingFlash, replace: true })}
        />
      ) : null}
      {billingEnabled ? (
        <BillingSettings
          justResumed={resumedFlash.returned}
          onResumeUnconfirmed={resumedFlash.dismiss}
        />
      ) : (
        <p className="text-sm text-muted-foreground">
          <FormattedMessage
            id="admin.settings.workspace.billing.planAndBillingAre"
            defaultMessage="Plan and billing are not enabled for this workspace."
          />
        </p>
      )}
    </SettingsPage>
  )
}

function CheckoutSuccessFlash(props: { onDismiss: () => void }) {
  const overview = useQuery(billingQueries.overview())
  const intl = useIntl()
  const copy = checkoutSuccessText(intl, overview.data)
  return (
    <BillingFlash tone="success" title={copy.title} body={copy.body} onDismiss={props.onDismiss} />
  )
}

function BillingFlash(props: {
  tone: 'success' | 'error'
  title: string
  body: string
  onDismiss: () => void
}) {
  const intl = useIntl()
  const [open, setOpen] = useState(true)
  if (!open) return null
  return (
    <Alert
      variant={props.tone === 'error' ? 'destructive' : 'default'}
      className={cn(props.tone === 'success' && 'border-success/30 bg-success/10 text-foreground')}
    >
      <AlertTitle>{props.title}</AlertTitle>
      <AlertDescription>{props.body}</AlertDescription>
      <button
        type="button"
        className="absolute top-3 end-3 text-muted-foreground hover:text-foreground"
        aria-label={intl.formatMessage({
          id: 'admin.settings.workspace.billing.dismiss',
          defaultMessage: 'Dismiss',
        })}
        onClick={() => {
          setOpen(false)
          props.onDismiss()
        }}
      >
        <XMarkIcon className="size-4" />
      </button>
    </Alert>
  )
}
