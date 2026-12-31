import { IntegrationList } from '@/components/admin/settings/integrations/integration-list'
import { lazy, Suspense } from 'react'
import { describePlanUpgrade } from '@/lib/shared/describe-upgrade'

const UpgradeScreen = lazy(() =>
  import('@/components/admin/upgrade').then((m) => ({ default: m.UpgradeScreen }))
)

export function IntegrationsSettingsBody(props: {
  enabled: boolean
  catalog: Parameters<typeof IntegrationList>[0]['catalog']
  integrations: Parameters<typeof IntegrationList>[0]['integrations']
}) {
  return props.enabled ? (
    <IntegrationList catalog={props.catalog} integrations={props.integrations} />
  ) : (
    <Suspense fallback={null}>
      <UpgradeScreen
        description={describePlanUpgrade('Integrations', 'business', { plural: true })}
      />
    </Suspense>
  )
}
