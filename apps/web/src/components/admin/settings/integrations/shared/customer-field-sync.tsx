import { useState } from 'react'
import { useIntl } from 'react-intl'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowRightIcon } from '@heroicons/react/24/outline'
import { toast } from 'sonner'
import { SettingRow } from '@/components/admin/settings/setting-row'
import { Button } from '@/components/ui/button'
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectItem,
} from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { usePermission } from '@/lib/client/hooks/use-permission'
import { adminQueries } from '@/lib/client/queries/admin'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { getIntegrationDisplayName } from '../integration-ui'
import {
  customerFields,
  fieldDefaults,
  isCompanyColumn,
  storedCustomerFields,
  type FieldSyncInput,
} from '@/lib/shared/customer-fields'
import { changeCustomerFieldsFn } from '@/lib/server/functions/customer-fields'

export function CustomerFieldSync({
  integrationId,
  provider,
  enabled,
  settings,
}: {
  integrationId: string
  provider: string
  enabled: boolean
  settings: unknown
}) {
  const people = usePermission(PERMISSIONS.PEOPLE_MANAGE)
  const attributes = usePermission(PERMISSIONS.USER_ATTRIBUTE_MANAGE)
  const company = usePermission(PERMISSIONS.COMPANY_MANAGE)
  const canViewUsers = usePermission(PERMISSIONS.USER_ATTRIBUTE_VIEW)
  const canViewCompanies = usePermission(PERMISSIONS.COMPANY_VIEW)
  if (!people || !attributes || !company || !canViewUsers || !canViewCompanies) return null
  return <MappingForm key={integrationId} {...{ integrationId, provider, enabled, settings }} />
}

function MappingForm({
  integrationId,
  provider,
  enabled,
  settings,
}: {
  integrationId: string
  provider: string
  enabled: boolean
  settings: unknown
}) {
  const intl = useIntl()
  const client = useQueryClient()
  const saved = storedCustomerFields.safeParse(settings).data
  const sources = customerFields(provider)
  const [draft, setDraft] = useState<FieldSyncInput>()
  const defaults = fieldDefaults(provider, saved)
  const input = draft ?? defaults
  const dirty = !!draft && JSON.stringify(draft) !== JSON.stringify(defaults)
  const { data: users = [] } = useQuery(adminQueries.userAttributes())
  const { data: companies = [] } = useQuery(adminQueries.companyAttributes())
  const mutation = useMutation({
    mutationFn: (settings?: FieldSyncInput) =>
      changeCustomerFieldsFn({ data: { integrationId, input: settings } }),
    onSuccess: async (result, settings) => {
      if (!result.ok) return
      await Promise.all([
        client.invalidateQueries({ queryKey: adminQueries.integrationByType(provider).queryKey }),
        client.invalidateQueries({ queryKey: adminQueries.userAttributes().queryKey }),
        client.invalidateQueries({ queryKey: adminQueries.companyAttributes().queryKey }),
      ])
      setDraft(undefined)
      toast.success(
        settings
          ? intl.formatMessage({ id: 'admin.shell.saveStatus.saved', defaultMessage: 'Saved' })
          : intl.formatMessage({
              id: 'admin.settings.integrations.sync.state.queued',
              defaultMessage: 'Queued',
            })
      )
    },
  })
  const disabled = !enabled || mutation.isPending
  const choose = (index: number, patch: { attributeKey?: string; enabled?: boolean }) => {
    mutation.reset()
    setDraft({
      ...input,
      fields: input.fields.map((f, i) => (i === index ? { ...f, ...patch } : f)),
    })
  }
  const columns = new Map([
    [
      'plan',
      intl.formatMessage({
        id: 'admin.settings.integrations.customerFields.plan',
        defaultMessage: 'Plan',
      }),
    ],
    [
      'mrrCents',
      intl.formatMessage({
        id: 'admin.settings.integrations.customerFields.mrr',
        defaultMessage: 'MRR',
      }),
    ],
    [
      'industry',
      intl.formatMessage({
        id: 'admin.settings.integrations.customerFields.industry',
        defaultMessage: 'Industry',
      }),
    ],
    [
      'size',
      intl.formatMessage({
        id: 'admin.settings.integrations.customerFields.size',
        defaultMessage: 'Size',
      }),
    ],
    [
      'website',
      intl.formatMessage({
        id: 'admin.settings.integrations.customerFields.website',
        defaultMessage: 'Website',
      }),
    ],
  ])
  const by = intl.formatMessage({
    id: 'admin.settings.integrations.customerFields.matchBy',
    defaultMessage: 'Match people by',
  })
  const companyLabel = intl.formatMessage({
    id: 'admin.shell.authorHoverCard.company',
    defaultMessage: 'Company',
  })
  const userLabel = intl.formatMessage({
    id: 'admin.shell.customerFields.user',
    defaultMessage: 'User',
  })
  return (
    <div className="space-y-4 border-t pt-4">
      <div className="space-y-1">
        <h3 className="text-sm font-medium">
          {intl.formatMessage({
            id: 'admin.settings.integrations.customerFields.title',
            defaultMessage: 'Customer fields',
          })}
        </h3>
        <p className="text-xs text-muted-foreground">
          {intl.formatMessage(
            {
              id: 'admin.settings.integrations.customerFields.source',
              defaultMessage: 'Inbound only. {app} stays the source.',
            },
            { app: getIntegrationDisplayName(provider) }
          )}
        </p>
      </div>
      <div className="space-y-1.5">
        <p className="text-sm font-medium">{by}</p>
        <div role="group" aria-label={by} className="grid grid-cols-2 gap-2">
          {(['email', 'company_id'] as const).map((value) => (
            <button
              key={value}
              type="button"
              aria-pressed={input.matchBy === value}
              className="rounded-lg border px-3 py-2 text-sm transition-colors hover:bg-muted aria-pressed:border-foreground/40 aria-pressed:bg-muted aria-pressed:font-medium disabled:opacity-60"
              disabled={disabled}
              onClick={() => setDraft({ ...input, matchBy: value })}
            >
              {value === 'email'
                ? intl.formatMessage({
                    id: 'admin.shell.settingsNav.email',
                    defaultMessage: 'Email',
                  })
                : intl.formatMessage({
                    id: 'admin.settings.integrations.customerFields.companyId',
                    defaultMessage: 'Company ID',
                  })}
            </button>
          ))}
        </div>
      </div>
      <div className="divide-y">
        {input.fields.map((f, index) => {
          const source = sources[index]
          const target = source.target === 'user' ? userLabel : companyLabel
          const attrs =
            f.target === 'user' ? users : companies.filter((a) => !isCompanyColumn(a.key))
          const choices = new Map([
            [source.attributeKey, columns.get(source.attributeKey) ?? source.attributeKey],
            ...attrs
              .filter((a) => /^[a-zA-Z][a-zA-Z0-9_]{0,63}$/.test(a.key))
              .map((a) => [a.key, a.label] as const),
          ])
          const label = target + ' · ' + f.external
          const switchId = 'customer-field-' + integrationId + '-' + index
          return (
            <SettingRow
              key={f.external}
              htmlFor={switchId}
              className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1.5 py-3 sm:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)_auto] [&>[data-slot=setting-row-control]]:contents [&_label]:max-w-full"
              label={
                <span className="min-w-0 font-normal">
                  <span className="block text-xs text-muted-foreground">{target}</span>
                  <span className="block truncate text-sm" title={f.external}>
                    {f.external}
                  </span>
                </span>
              }
              control={
                <>
                  <ArrowRightIcon
                    aria-hidden
                    className="hidden size-4 text-muted-foreground sm:block rtl:-scale-x-100"
                  />
                  <div className="col-start-1 row-start-2 min-w-0 sm:col-start-auto sm:row-start-auto">
                    <Select
                      value={f.attributeKey}
                      disabled={disabled}
                      onValueChange={(attributeKey) => choose(index, { attributeKey })}
                    >
                      <SelectTrigger aria-label={label} className="w-full">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {[...choices].map(([key, name]) => (
                          <SelectItem key={key} value={key}>
                            {name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <Switch
                    id={switchId}
                    checked={f.enabled}
                    disabled={disabled}
                    aria-label={label}
                    onCheckedChange={(checked) => choose(index, { enabled: checked })}
                  />
                </>
              }
            />
          )
        })}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {saved?.lastSyncedAt && (
          <span className="me-auto text-xs text-muted-foreground">
            {intl.formatMessage({
              id: 'admin.settings.integrations.integrationHealthPanel.lastSyncReceived',
              defaultMessage: 'Last sync received',
            })}{' '}
            {intl.formatDate(saved.lastSyncedAt, { dateStyle: 'medium', timeStyle: 'short' })}
          </span>
        )}
        {dirty ? (
          <Button size="sm" disabled={disabled} onClick={() => mutation.mutate(input)}>
            {intl.formatMessage({ id: 'admin.shell.authorSelector.save', defaultMessage: 'Save' })}
          </Button>
        ) : (
          <Button
            size="sm"
            variant="outline"
            disabled={disabled || !input.fields.some((f) => f.enabled)}
            onClick={() => mutation.mutate(undefined)}
          >
            {intl.formatMessage({
              id: 'admin.settings.integrations.customerFields.syncNow',
              defaultMessage: 'Sync now',
            })}
          </Button>
        )}
      </div>
      {(mutation.isError || mutation.data?.ok === false) && (
        <p role="alert" className="text-sm text-destructive">
          {mutation.data?.ok === false && mutation.data.reason === 'limited'
            ? intl.formatMessage({
                id: 'admin.settings.integrations.customerFields.limit',
                defaultMessage: 'Wait five minutes between syncs.',
              })
            : intl.formatMessage({
                id: 'admin.settings.integrations.integrationSyncHistory.couldNotUpdate',
                defaultMessage: 'Could not update this sync',
              })}
        </p>
      )}
    </div>
  )
}
