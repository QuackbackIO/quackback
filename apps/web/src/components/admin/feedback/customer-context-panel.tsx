/**
 * Customer-context panel (IF WO-9). Renders normalized enrichment cards from
 * connected CRM integrations (Zendesk/HubSpot/Intercom) for a post's author.
 * Fetched ON DEMAND (only when an author email exists and the query is
 * enabled) — never eagerly per post row. Renders nothing when there's no
 * email or no connected provider returns a match. When no connected provider
 * could answer, the post detail request already says so and seeds the query.
 *
 * Above the CRM cards it shows the post's reporter snapshot ("When posted")
 * beside the author's current custom attributes ("Now", from user.metadata)
 * when the viewer has permission to read them.
 */
import { FormattedMessage, useIntl, type IntlShape } from 'react-intl'
import { useQuery } from '@tanstack/react-query'
import type { PrincipalId } from '@quackback/ids'
import type { EnrichmentCard } from '@/lib/server/functions/customer-context'
import { customerContextQuery } from '@/lib/client/queries/customer-context'
import { usePermission } from '@/lib/client/hooks/use-permission'
import { PERMISSIONS } from '@/lib/shared/permissions'
import type { UserAttributeType } from '@/lib/shared/db-types'
import { LocalDate } from '@/components/ui/local-date'
import { getIntegrationIcon } from '@/components/admin/settings/integrations/integration-ui'
import { ArrowTopRightOnSquareIcon } from '@heroicons/react/16/solid'

interface CustomerContextPanelProps {
  /** Real author email (already sanitized — synthetic anon emails are null). */
  email: string | null | undefined
  /** The author's principal, for their current custom attributes (null for none). */
  principalId?: string | null
  /** Where the author was when posting (reporter snapshot of the post). */
  reporterSnapshot?: Record<string, string> | null
}

interface AttributeDefinitionLike {
  key: string
  label: string
  type: UserAttributeType
  currencyCode?: string | null
}

interface AttributeRow {
  key: string
  label: string
  type: UserAttributeType | null
  value: string
}

const ATTRIBUTE_DATE_TIME: Intl.DateTimeFormatOptions = {
  month: 'short',
  day: 'numeric',
  year: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
}

function parseMetadata(metadata: string | null | undefined): Record<string, unknown> {
  if (!metadata) return {}
  try {
    const parsed = JSON.parse(metadata) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const out: Record<string, unknown> = {}
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (!key.startsWith('_')) out[key] = value
    }
    return out
  } catch {
    return {}
  }
}

function formatBoolean(value: boolean, intl: IntlShape): string {
  return value
    ? intl.formatMessage({ id: 'common.yes', defaultMessage: 'Yes' })
    : intl.formatMessage({ id: 'common.no', defaultMessage: 'No' })
}

function formatAttributeValue(
  value: unknown,
  def: AttributeDefinitionLike | undefined,
  intl: IntlShape
): string | null {
  if (value === null || value === undefined || value === '') return null
  if (typeof value === 'boolean') return formatBoolean(value, intl)
  if (def?.type === 'boolean' && (value === 'true' || value === 'false')) {
    return formatBoolean(value === 'true', intl)
  }
  if (def?.type === 'currency' && def.currencyCode) {
    const n = Number(value)
    if (!Number.isNaN(n)) {
      try {
        return intl.formatNumber(n, { style: 'currency', currency: def.currencyCode })
      } catch {
        // Unknown currency code: fall through to plain text.
      }
    }
  }
  return typeof value === 'object' ? JSON.stringify(value) : String(value)
}

function buildAttributeRows(
  values: Record<string, unknown>,
  definitions: readonly AttributeDefinitionLike[],
  intl: IntlShape
): AttributeRow[] {
  const rows: AttributeRow[] = []
  const seen = new Set<string>()
  for (const def of definitions) {
    if (!Object.prototype.hasOwnProperty.call(values, def.key)) continue
    seen.add(def.key)
    const value = formatAttributeValue(values[def.key], def, intl)
    if (value === null) continue
    rows.push({ key: def.key, label: def.label || def.key, type: def.type, value })
  }
  for (const [key, raw] of Object.entries(values)) {
    if (seen.has(key) || key.startsWith('_')) continue
    const value = formatAttributeValue(raw, undefined, intl)
    if (value === null) continue
    rows.push({ key, label: key, type: null, value })
  }
  return rows
}

function AttributeRowList({ rows }: { rows: AttributeRow[] }) {
  return (
    <div className="space-y-1 text-xs" data-testid="user-custom-attributes">
      {rows.map((row) => (
        <div key={row.key} className="flex items-center justify-between gap-3">
          <span className="min-w-0 truncate text-muted-foreground" title={row.key}>
            {row.label}
          </span>
          <span className="min-w-0 truncate text-end font-medium text-foreground" title={row.value}>
            {row.type === 'date' ? (
              <LocalDate date={row.value} options={ATTRIBUTE_DATE_TIME} />
            ) : (
              row.value
            )}
          </span>
        </div>
      ))}
    </div>
  )
}

export function CustomerContextPanel({
  email,
  principalId,
  reporterSnapshot,
}: CustomerContextPanelProps) {
  const intl = useIntl()
  const { data: cards = [] } = useQuery({
    ...customerContextQuery(email ?? ''),
    enabled: !!email,
  })
  const canViewPeople = usePermission(PERMISSIONS.PEOPLE_VIEW)
  const canViewDefinitions = usePermission(PERMISSIONS.USER_ATTRIBUTE_VIEW)
  const hasSnapshot = !!reporterSnapshot && Object.keys(reporterSnapshot).length > 0
  const { data: author } = useQuery({
    queryKey: ['conversation-panels', 'contact', principalId],
    queryFn: async () =>
      (await import('@/lib/server/functions/admin')).getPortalUserFn({
        data: { principalId: principalId as PrincipalId },
      }),
    enabled: hasSnapshot && canViewPeople && !!principalId,
  })
  const hasAuthorMetadata = !!author?.metadata
  const { data: definitions = [] } = useQuery({
    queryKey: ['admin', 'userAttributes'],
    queryFn: async () =>
      (await import('@/lib/server/functions/user-attributes')).listUserAttributesFn(),
    enabled: canViewDefinitions && (hasSnapshot || hasAuthorMetadata),
    staleTime: 60_000,
  })
  const activeDefinitions = canViewDefinitions ? definitions : []
  const postedRows = hasSnapshot
    ? buildAttributeRows(reporterSnapshot!, activeDefinitions, intl)
    : []
  const attributeRows = hasAuthorMetadata
    ? buildAttributeRows(parseMetadata(author?.metadata), activeDefinitions, intl)
    : []
  const showCards = !!email && cards.length > 0

  if (!showCards && attributeRows.length === 0 && postedRows.length === 0) return null

  return (
    <div className="space-y-2">
      <h3 className="text-[11px] font-medium text-muted-foreground">
        <FormattedMessage
          id="admin.feedback.customerContext.customerContext"
          defaultMessage="Customer context"
        />
      </h3>
      <div className="space-y-2">
        {postedRows.length > 0 && (
          <div className="space-y-1.5 rounded-lg border border-border/50 bg-card p-3">
            <p className="text-[11px] font-medium text-muted-foreground">
              <FormattedMessage
                id="admin.feedback.customerContext.whenPosted"
                defaultMessage="When posted"
              />
            </p>
            <AttributeRowList rows={postedRows} />
          </div>
        )}
        {attributeRows.length > 0 && (
          <div className="space-y-1.5 rounded-lg border border-border/50 bg-card p-3">
            {postedRows.length > 0 && (
              <p className="text-[11px] font-medium text-muted-foreground">
                <FormattedMessage id="admin.feedback.customerContext.now" defaultMessage="Now" />
              </p>
            )}
            <AttributeRowList rows={attributeRows} />
          </div>
        )}
        {showCards && cards.map((card) => <ContextCard key={card.provider} card={card} />)}
      </div>
    </div>
  )
}

function ContextCard({ card }: { card: EnrichmentCard }) {
  const intl = useIntl()
  const Icon = getIntegrationIcon(card.provider)
  return (
    <div className="rounded-lg border border-border/50 bg-card p-3">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          {Icon && <Icon className="h-4 w-4 shrink-0" />}
          <div className="min-w-0">
            {card.name && <div className="truncate text-sm font-medium">{card.name}</div>}
            {card.company && (
              <div className="truncate text-xs text-muted-foreground">{card.company}</div>
            )}
          </div>
        </div>
        {card.url && (
          <a
            href={card.url}
            target="_blank"
            rel="noopener noreferrer"
            className="shrink-0 text-muted-foreground hover:text-foreground"
            title={intl.formatMessage({
              id: 'admin.feedback.customerContext.openInTool',
              defaultMessage: 'Open in tool',
            })}
          >
            <ArrowTopRightOnSquareIcon className="h-4 w-4" />
          </a>
        )}
      </div>
      {card.fields.length > 0 && (
        <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
          {card.fields.map((f) => (
            <div key={f.label} className="contents">
              <dt className="text-muted-foreground">{f.label}</dt>
              <dd className="truncate text-end font-medium">{f.value}</dd>
            </div>
          ))}
        </dl>
      )}
    </div>
  )
}
