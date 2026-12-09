import { FormattedMessage, useIntl } from 'react-intl'
import { useState } from 'react'
import { assertSettingsPageAccess } from '@/lib/shared/settings-page-access'
import { useIsMutating, useMutation, useMutationState, useQueryClient } from '@tanstack/react-query'
import { createFileRoute, useRouter } from '@tanstack/react-router'
import { z } from 'zod'
import { Badge } from '@/components/ui/badge'
import { SettingsPage } from '@/components/admin/settings/settings-page'
import { SettingRow, SettingRows } from '@/components/admin/settings/setting-row'
import { AUTOSAVE } from '@/lib/client/autosave'
import { SettingsCard } from '@/components/admin/settings/settings-card'
import { updateWorkspaceNameFn } from '@/lib/server/functions/settings'
import { getCloudIdentityFn, updateCloudIdentityFn } from '@/lib/server/functions/cloud-identity'
import { updateFeatureFlagsFn } from '@/lib/server/functions/feature-flags'
import { useDebouncedSave } from '@/lib/client/hooks/use-debounced-save'
import { isPathManagedFromBootstrap, MANAGED_PATHS } from '@/lib/client/config-file'
import { settingsQueries } from '@/lib/client/queries/settings'
import {
  DEFAULT_FEATURE_FLAGS,
  PRODUCT_DEFINITIONS,
  getProductFlagUpdate,
  isProductEnabled,
  type FeatureFlags,
  type ProductId,
} from '@/lib/shared/types'
import { Switch } from '@/components/ui/switch'
import { WorkspaceDataCard } from '@/components/admin/settings/workspace-data-card'
import { WorkspaceDangerCard } from '@/components/admin/settings/workspace-danger-card'
import { WorkspaceIdentityCard } from '@/components/admin/settings/workspace-identity-card'
import { readBatch } from '@/lib/client/queries/read-batch'
import { useManagedFieldPaths, useWorkspaceSettings } from '@/lib/client/hooks/use-root-context'
import { adminPageHead } from '@/lib/client/admin-head'
import { AreaMessages } from '@/components/shared/area-messages'
import { LanguageCard } from '@/components/admin/settings/language/language-card'
import { postTranslationStatusQuery } from '@/lib/client/queries/post-translation-status'
import { seedAdminAreas } from '@/lib/shared/i18n'
import { PRODUCT_WORDS } from '@/components/admin/settings/product-words'

/** Every module switch save, so any copy of the page knows one is on its way. */
const PRODUCT_SAVE_KEY = ['settings', 'featureFlags', 'save'] as const

const searchSchema = z.object({
  /** `logo` scrolls to the workspace logo and highlights it. */
  focus: z.enum(['logo']).optional().catch(undefined),
})

export const Route = createFileRoute('/admin/settings/general')({
  head: adminPageHead('General settings'),
  validateSearch: searchSchema,
  loader: async ({ context }) => {
    assertSettingsPageAccess(context.permissions, '/admin/settings/general')
    const ensure = readBatch(context.queryClient)
    const [cloudIdentity] = await Promise.all([
      getCloudIdentityFn(),
      ensure(settingsQueries.logo()),
      ensure(postTranslationStatusQuery()),
    ])
    return {
      cloudIdentity,
      ...(await seedAdminAreas(context.personLocale, 'adminWorkspaceSettings')),
    }
  },
  component: GeneralSettingsPage,
})

function GeneralSettingsPage() {
  const intl = useIntl()
  const settings = useWorkspaceSettings()
  const managedFieldPaths = useManagedFieldPaths()
  const { cloudIdentity } = Route.useLoaderData()
  const { focus } = Route.useSearch()
  const workspaceNameManaged = isPathManagedFromBootstrap(
    MANAGED_PATHS.WORKSPACE_NAME,
    managedFieldPaths ?? []
  )

  const [workspaceName, setWorkspaceName] = useState(
    cloudIdentity?.displayName ?? settings?.name ?? ''
  )
  const queryClient = useQueryClient()
  const router = useRouter()

  // The switches show the saved flags with any save still on its way laid over
  // them, so a copy of the page mounted mid-save (after a trip to another page)
  // shows the choice too, and a failed save drops out on its own.
  const pendingFlagUpdates = useMutationState({
    filters: { mutationKey: PRODUCT_SAVE_KEY, status: 'pending' },
    select: (mutation) => mutation.state.variables as Partial<FeatureFlags>,
  })
  const localFlags: FeatureFlags = Object.assign(
    {},
    (settings?.featureFlags as FeatureFlags | undefined) ?? DEFAULT_FEATURE_FLAGS,
    ...pendingFlagUpdates
  )
  const productBusy = useIsMutating({ mutationKey: PRODUCT_SAVE_KEY }) > 0

  const productMutation = useMutation({
    mutationKey: PRODUCT_SAVE_KEY,
    meta: AUTOSAVE,
    mutationFn: (update: Partial<FeatureFlags>) => updateFeatureFlagsFn({ data: update }),
    onSuccess: () => {
      // A product toggle flips feature-flag-driven nav entries and routes. Those
      // flags live in the root route context (getBootstrapData → settings.
      // featureFlags), which the admin sidebar reads via useRouteContext, so a
      // router.invalidate() re-runs the root beforeLoad and refreshes the flags —
      // the nav updates without a full page reload. Also refresh the portalConfig
      // query, the one settings query whose payload reflects product flags.
      // Held until the flags are fresh, so the switch does not show the old
      // value between the save and the refresh.
      void queryClient.invalidateQueries({ queryKey: ['settings', 'portalConfig'] })
      return router.invalidate()
    },
  })

  const nameMutation = useMutation({
    meta: AUTOSAVE,
    mutationFn: async (trimmed: string) => {
      if (cloudIdentity) {
        if (trimmed !== cloudIdentity.displayName) {
          await updateCloudIdentityFn({ data: { displayName: trimmed } })
          await router.invalidate()
        }
      } else if (trimmed !== settings?.name) {
        await updateWorkspaceNameFn({ data: { name: trimmed } })
      }
    },
  })

  // Debounced workspace name save. `useDebouncedSave` flushes any pending
  // value on unmount, so navigating away mid-debounce does not drop it.
  const { queue: queueNameSave } = useDebouncedSave<string>((value) => {
    const trimmed = value.trim()
    if (!trimmed) return
    // The global autosave handler reports a failure.
    nameMutation.mutate(trimmed)
  }, 800)

  const handleNameChange = (value: string) => {
    setWorkspaceName(value)
    queueNameSave(value)
  }

  const handleProductToggle = (productId: ProductId, enabled: boolean) => {
    productMutation.mutate(getProductFlagUpdate(productId, enabled))
  }

  return (
    <SettingsPage page="/admin/settings/general">
      <WorkspaceIdentityCard
        workspaceName={workspaceName}
        managed={!cloudIdentity && workspaceNameManaged}
        onWorkspaceNameChange={handleNameChange}
        maxLength={cloudIdentity ? 80 : undefined}
        focusLogo={focus === 'logo'}
      />

      <AreaMessages area="languageSettings">
        <LanguageCard />
      </AreaMessages>

      <SettingsCard
        title={intl.formatMessage({
          id: 'admin.settings.workspace.general.modules',
          defaultMessage: 'Modules',
        })}
        description={intl.formatMessage({
          id: 'admin.settings.workspace.general.chooseTheQuackbackModules',
          defaultMessage: 'Choose the Quackback modules available to your team and customers.',
        })}
      >
        <SettingRows>
          {PRODUCT_DEFINITIONS.map((product) => {
            // The public portal homepage is the feedback board, so turning this
            // one off leaves the portal root with nothing to render.
            const alwaysOn = product.id === 'feedback'
            return (
              <SettingRow
                key={product.id}
                label={intl.formatMessage(PRODUCT_WORDS[product.id].label)}
                description={intl.formatMessage(PRODUCT_WORDS[product.id].description)}
                htmlFor={alwaysOn ? undefined : `product-${product.id}`}
                control={
                  alwaysOn ? (
                    <Badge id={`product-${product.id}`} variant="secondary">
                      <FormattedMessage
                        id="admin.settings.workspace.general.alwaysOn"
                        defaultMessage="Always on"
                      />
                    </Badge>
                  ) : (
                    <Switch
                      id={`product-${product.id}`}
                      checked={isProductEnabled(localFlags, product.id)}
                      onCheckedChange={(checked) => handleProductToggle(product.id, checked)}
                      disabled={productBusy}
                    />
                  )
                }
              />
            )
          })}
        </SettingRows>
      </SettingsCard>

      <WorkspaceDataCard />

      <WorkspaceDangerCard
        cloudEnabled={Boolean(cloudIdentity)}
        workspaceName={cloudIdentity?.displayName ?? settings?.name ?? ''}
      />
    </SettingsPage>
  )
}
