import { lazy, useState } from 'react'
import { FormattedMessage, useIntl } from 'react-intl'
import { Link } from '@tanstack/react-router'
import { ChevronRightIcon, KeyIcon, MagnifyingGlassIcon } from '@heroicons/react/24/outline'
import { useDebouncedSearch } from '@/components/shared/search-input'
import { StateBadge } from '@/components/shared/state-badge'
import { Input } from '@/components/ui/input'
import { INTEGRATION_ICON_MAP } from '@/components/icons/integration-icons'
import type {
  IntegrationCatalogEntry,
  IntegrationCategory,
  IntegrationDirectorySummary,
  PlatformCredentialField,
} from '@/lib/shared/integration-types'
import { canInstallIntegration } from '@/lib/shared/integration-connect'
import { cn } from '@/lib/shared/utils'
import { usePermission } from '@/lib/client/hooks/use-permission'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { categoryWord } from './catalogue-words'
import { directoryDescription, searchDirectory } from './directory-entries'
import { useDirectory, useDirectoryReturn } from './directory-state'

const PlatformCredentialsDialog = lazy(() =>
  import('./platform-credentials-dialog').then((m) => ({ default: m.PlatformCredentialsDialog }))
)

const CATEGORY_ORDER: IntegrationCategory[] = [
  'notifications',
  'issue_tracking',
  'support_crm',
  'user_data',
  'automation',
]

interface IntegrationStatus {
  id: string
  status: string
  summary?: IntegrationDirectorySummary
}

interface IntegrationListProps {
  catalog: IntegrationCatalogEntry[]
  integrations: IntegrationStatus[]
}

interface SelectedIntegration {
  type: string
  name: string
  fields: PlatformCredentialField[]
}

export function IntegrationSearch() {
  const intl = useIntl()
  const { filters, onChange } = useDirectory()
  const { value, setValue } = useDebouncedSearch({
    externalValue: filters.appSearch,
    onChange: (appSearch) => onChange({ appSearch, appCategory: filters.appCategory }),
    delay: 150,
  })
  const label = intl.formatMessage({
    id: 'admin.integrationCatalog.directory.search',
    defaultMessage: 'Search apps or areas',
  })
  return (
    <div className="relative w-screen max-w-full sm:w-60 [span:empty+&]:-ms-3">
      <MagnifyingGlassIcon
        aria-hidden="true"
        className="pointer-events-none absolute start-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
      />
      <Input
        type="search"
        aria-label={label}
        placeholder={label}
        autoComplete="off"
        value={value}
        onChange={(event) => setValue(event.target.value)}
        className="h-9 bg-card ps-8"
      />
    </div>
  )
}

function ConnectionBadge({ status }: { status: string }) {
  if (status === 'active') return <StateBadge state="connected" />
  if (status === 'paused') return <StateBadge state="off" />
  if (status === 'error') return <StateBadge state="error" />
  return <StateBadge state="pending" />
}

export function IntegrationList({ catalog, integrations }: IntegrationListProps) {
  const intl = useIntl()
  const [selectedIntegration, setSelectedIntegration] = useState<SelectedIntegration | null>(null)
  const { filters, onChange } = useDirectory()
  const { appSearch: query = '', appCategory: category = 'all' } = filters
  const { list, remember } = useDirectoryReturn()
  const canManage = usePermission(PERMISSIONS.INTEGRATION_MANAGE)
  const accounts = new Map(integrations.map((account) => [account.id, account]))
  const matches = searchDirectory(intl, catalog, query)
  const filtered = matches
    .filter((entry) => category === 'all' || entry.category === category)
    .sort((a, b) => CATEGORY_ORDER.indexOf(a.category) - CATEGORY_ORDER.indexOf(b.category))
  const groups = [
    {
      title: intl.formatMessage({
        id: 'admin.integrationCatalog.directory.installed',
        defaultMessage: 'Installed',
      }),
      entries: filtered.filter((entry) => accounts.has(entry.id)),
    },
    {
      title: intl.formatMessage({
        id: 'admin.integrationCatalog.directory.available',
        defaultMessage: 'Available',
      }),
      entries: filtered.filter((entry) => !accounts.has(entry.id)),
    },
  ]
  const categories = CATEGORY_ORDER.filter((cat) => catalog.some((entry) => entry.category === cat))

  return (
    <div ref={list} className="@container space-y-5">
      <div
        role="group"
        aria-label={intl.formatMessage({
          id: 'admin.settings.integrations.integrationList.categories',
          defaultMessage: 'Categories',
        })}
        className="flex flex-wrap gap-1.5"
      >
        {[
          {
            id: 'all' as const,
            label: intl.formatMessage({
              id: 'admin.settings.integrations.integrationList.all',
              defaultMessage: 'All',
            }),
            count: matches.length,
          },
          ...categories.map((cat) => ({
            id: cat,
            label: categoryWord(intl, cat),
            count: matches.filter((entry) => entry.category === cat).length,
          })),
        ].map((chip) => (
          <button
            key={chip.id}
            type="button"
            onClick={() =>
              onChange({
                appSearch: filters.appSearch,
                appCategory: chip.id === 'all' ? undefined : chip.id,
              })
            }
            aria-pressed={category === chip.id}
            className={cn(
              'h-8 rounded-full border px-3 text-[13px] transition-colors',
              category === chip.id
                ? 'border-transparent bg-muted font-medium text-foreground'
                : 'border-border/60 text-muted-foreground hover:bg-muted/50 hover:text-foreground'
            )}
          >
            {chip.label}{' '}
            <span className="ms-0.5 tabular-nums text-muted-foreground">
              {intl.formatNumber(chip.count)}
            </span>
          </button>
        ))}
      </div>

      {groups.map(
        ({ title, entries }) =>
          entries.length > 0 && (
            <section key={title} aria-label={title} className="space-y-2.5">
              <h2 className="flex items-center gap-2 text-sm font-semibold">
                {title}
                <span className="text-xs font-normal tabular-nums text-muted-foreground">
                  {intl.formatNumber(entries.length)}
                </span>
              </h2>
              <div className="grid grid-cols-1 gap-3 @lg:grid-cols-2 @3xl:grid-cols-3">
                {entries.map((entry) => (
                  <IntegrationTile
                    key={entry.id}
                    entry={entry}
                    account={accounts.get(entry.id)}
                    canManage={canManage}
                    onOpen={remember}
                    onConfigure={setSelectedIntegration}
                  />
                ))}
              </div>
            </section>
          )
      )}
      {!filtered.length && (
        <div className="space-y-2 py-10 text-center text-sm">
          <p role="status" className="text-muted-foreground">
            <FormattedMessage
              id="admin.settings.integrations.destinationPicker.noMatches"
              defaultMessage="No matches."
            />
          </p>
          <button
            type="button"
            className="font-medium underline underline-offset-4"
            onClick={() => onChange({ appSearch: undefined, appCategory: undefined })}
          >
            <FormattedMessage
              id="admin.integrationCatalog.directory.clear"
              defaultMessage="Clear filters"
            />
          </button>
        </div>
      )}
      {selectedIntegration && (
        <PlatformCredentialsDialog
          integrationType={selectedIntegration.type}
          integrationName={selectedIntegration.name}
          fields={selectedIntegration.fields}
          open
          onOpenChange={(open) => {
            if (!open) setSelectedIntegration(null)
          }}
        />
      )}
    </div>
  )
}

function IntegrationTile({
  entry,
  account,
  canManage,
  onOpen,
  onConfigure,
}: {
  entry: IntegrationCatalogEntry
  account?: IntegrationStatus
  canManage: boolean
  onOpen: (id: string) => void
  onConfigure: (selection: SelectedIntegration) => void
}) {
  const intl = useIntl()
  const Icon = INTEGRATION_ICON_MAP[entry.id]
  const installable = canInstallIntegration(entry)
  const unavailable = !installable && !entry.configurable
  const interactive = canManage && !unavailable
  const credentials =
    !installable && entry.configurable && canManage
      ? intl.formatMessage({
          id: 'admin.settings.integrations.integrationDetail.configureCredentials',
          defaultMessage: 'Configure credentials',
        })
      : undefined
  const description =
    account && credentials
      ? credentials
      : directoryDescription(
          intl,
          entry,
          canManage && account?.status === 'active' ? account.summary : undefined
        )
  const className = cn(
    'flex min-w-0 items-center gap-3 rounded-panel border border-border bg-card p-3 text-start transition-colors',
    interactive &&
      'hover:bg-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring'
  )
  const body = (
    <>
      <span
        className={cn('flex size-8 shrink-0 items-center justify-center rounded-lg', entry.iconBg)}
        aria-hidden="true"
      >
        {Icon ? (
          <Icon className="size-4 text-white" />
        ) : (
          <span className="text-xs font-semibold text-white">{entry.name.charAt(0)}</span>
        )}
      </span>
      <span className="min-w-0 flex-1 space-y-1">
        <span className="flex flex-wrap items-center justify-between gap-x-1.5 gap-y-1">
          <span className="text-sm font-medium text-foreground">{entry.name}</span>
          {unavailable ? (
            <span className="text-xs text-muted-foreground">
              <FormattedMessage
                id="admin.settings.integrations.integrationList.comingSoon"
                defaultMessage="Coming soon"
              />
            </span>
          ) : account ? (
            <ConnectionBadge status={account.status} />
          ) : credentials ? (
            <KeyIcon aria-hidden="true" className="size-4 text-muted-foreground" />
          ) : (
            interactive && (
              <ChevronRightIcon
                aria-hidden="true"
                className="size-3.5 text-muted-foreground rtl:-scale-x-100"
              />
            )
          )}
        </span>
        <span title={description} className="line-clamp-2 text-xs leading-4 text-muted-foreground">
          {description}
        </span>
      </span>
    </>
  )

  if (!interactive)
    return (
      <div data-settings-tile="" className={className}>
        {body}
      </div>
    )
  if (installable) {
    return (
      <Link
        to={entry.settingsPath}
        data-settings-tile=""
        data-integration={entry.id}
        preload={false}
        className={className}
        onClick={(event) => {
          if (!event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) onOpen(entry.id)
        }}
      >
        {body}
      </Link>
    )
  }
  return (
    <button
      type="button"
      aria-haspopup="dialog"
      title={credentials}
      data-settings-tile=""
      data-integration={entry.id}
      className={className}
      onClick={() =>
        onConfigure({
          type: entry.id,
          name: entry.name,
          fields: entry.platformCredentialFields ?? [],
        })
      }
    >
      {body}
    </button>
  )
}
