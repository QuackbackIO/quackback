import { FormattedMessage, useIntl } from 'react-intl'
import { useQuery, useSuspenseQuery } from '@tanstack/react-query'
import { createFileRoute } from '@tanstack/react-router'
import { assertSettingsPageAccess } from '@/lib/shared/settings-page-access'
import { SettingsPage } from '@/components/admin/settings/settings-page'
import { CheckoutBuilder } from '@/components/admin/settings/billing/checkout-builder'
import { billingQueries } from '@/lib/client/queries/billing'
import { parseCheckoutSearch, type CheckoutSearch } from '@/lib/shared/billing/checkout-path'
import type { BillingCatalogue } from '@/lib/server/control-plane/client'
import { useBillingEnabled } from '@/lib/client/hooks/use-root-context'
import { useCanChangePlan } from '@/lib/client/hooks/use-permission'
import { adminPageHead } from '@/lib/client/admin-head'
import { seedAdminAreas } from '@/lib/shared/i18n'

// The trailing underscore on "billing_" keeps this a sibling of Plans &
// billing rather than a child rendered inside it. The URL is still
// /admin/settings/billing/checkout.
export const Route = createFileRoute('/admin/settings/billing_/checkout')({
  head: adminPageHead('Checkout'),
  validateSearch: (search: Record<string, unknown>): CheckoutSearch => parseCheckoutSearch(search),
  loader: async ({ context }) => {
    assertSettingsPageAccess(context.permissions, '/admin/settings/billing/checkout')
    await Promise.all([
      context.queryClient.ensureQueryData(billingQueries.overview()),
      context.queryClient.ensureQueryData(billingQueries.catalogue()).catch(() => null),
    ])
    return seedAdminAreas(context.personLocale, 'adminWorkspaceSettings')
  },
  component: CheckoutPage,
})

function CheckoutPage() {
  const intl = useIntl()
  const billingEnabled = useBillingEnabled()
  const canChangePlan = useCanChangePlan()
  const search = Route.useSearch()
  const navigate = Route.useNavigate()
  const { data: overview } = useSuspenseQuery(billingQueries.overview())
  const catalogue = useQuery(billingQueries.catalogue())
  const catalogueData = (catalogue.data ?? null) as BillingCatalogue | null

  const selection = {
    plan: search.plan ?? null,
    period: search.period ?? 'annual',
    branding: search.branding ?? false,
  }

  return (
    <SettingsPage
      title={intl.formatMessage({
        id: 'admin.settings.workspace.checkout.configureYourPlan',
        defaultMessage: 'Configure your plan',
      })}
      description={intl.formatMessage({
        id: 'admin.settings.workspace.checkout.chooseAPlanAnd',
        defaultMessage: 'Choose a plan and billing cycle. Payment happens on the next step.',
      })}
      width="wide"
      crumbs={[
        {
          label: intl.formatMessage({
            id: 'admin.shell.settingsNav.billing',
            defaultMessage: 'Plan & billing',
          }),
          to: '/admin/settings/billing',
          search: { checkout: undefined, billing_error: undefined },
        },
      ]}
    >
      {!billingEnabled || !overview ? (
        <p className="text-sm text-muted-foreground">
          <FormattedMessage
            id="admin.settings.workspace.checkout.planAndBillingAre"
            defaultMessage="Plan and billing are not enabled for this workspace."
          />
        </p>
      ) : catalogue.isLoading ? (
        <p className="text-sm text-muted-foreground">
          <FormattedMessage
            id="admin.settings.workspace.checkout.loadingPlans"
            defaultMessage="Loading plans…"
          />
        </p>
      ) : !catalogueData ? (
        <p role="alert" className="text-[13px] text-destructive">
          <FormattedMessage
            id="admin.settings.workspace.checkout.couldnTLoadPlans"
            defaultMessage="Couldn’t load plans. Try again in a moment."
          />
        </p>
      ) : (
        <CheckoutBuilder
          overview={overview}
          catalogue={catalogueData}
          selection={selection}
          canChangePlan={canChangePlan}
          onChange={(next) =>
            navigate({
              search: (previous) => {
                const merged = { ...previous, ...next }
                if (!merged.branding) delete merged.branding
                return merged
              },
              replace: true,
            })
          }
        />
      )}
    </SettingsPage>
  )
}
