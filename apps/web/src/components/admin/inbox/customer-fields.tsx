import { useId, useState, type ReactNode } from 'react'
import { ChevronDownIcon } from '@heroicons/react/24/outline'
import { useQuery } from '@tanstack/react-query'
import { useOptionalIntl } from '@/components/ui/use-optional-intl'
import { usePermission } from '@/lib/client/hooks/use-permission'
import { PERMISSIONS } from '@/lib/shared/permissions'

type Row = { label: string; value: ReactNode }
type Definition = { label: string; key: string }

/** Only configured attributes belong in the sidebar. In particular never
 * render raw metadata, external identifiers or provider provenance. */
export function visibleAttributes(
  values: Record<string, unknown>,
  definitions: Definition[]
): Row[] {
  return definitions.flatMap(({ key, label }) => {
    const value = values[key]
    if (
      !Object.hasOwn(values, key) ||
      key.startsWith('_') ||
      value === '' ||
      !['string', 'number', 'boolean'].includes(typeof value)
    )
      return []
    return [{ label, value: String(value) }]
  })
}

export function CustomerSection({
  title,
  rows,
  children,
}: {
  title: string
  rows: Row[]
  children?: ReactNode
}) {
  const intl = useOptionalIntl()
  const [open, setOpen] = useState(true)
  const [expanded, setExpanded] = useState(false)
  const id = useId()
  return (
    <section className="space-y-2">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={id}
        className="flex w-full items-center justify-between text-xs font-medium"
        onClick={() => setOpen((v) => !v)}
      >
        {title}
        <ChevronDownIcon
          aria-hidden
          className={open ? 'size-3.5' : 'size-3.5 -rotate-90 rtl:rotate-90'}
        />
      </button>
      {open && (
        <div id={id} className="space-y-2">
          <dl className="space-y-1.5 text-xs">
            {rows.slice(0, expanded ? undefined : 5).map(({ label, value }, index) => (
              <div
                key={index}
                className="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)] items-center gap-2"
              >
                <dt className="break-words text-muted-foreground">{label}</dt>
                <dd className="min-w-0 break-words text-end font-medium [overflow-wrap:anywhere]">
                  {value}
                </dd>
              </div>
            ))}
          </dl>
          {rows.length > 5 && (
            <button
              type="button"
              aria-expanded={expanded}
              className="text-xs text-muted-foreground hover:underline"
              onClick={() => setExpanded((v) => !v)}
            >
              {expanded
                ? intl.formatMessage({
                    id: 'admin.shell.expandableQuote.showLess',
                    defaultMessage: 'Show less',
                  })
                : intl.formatMessage({
                    id: 'admin.inbox.customerFields.showAll',
                    defaultMessage: 'Show all',
                  })}
            </button>
          )}
          {children}
        </div>
      )}
    </section>
  )
}

function readValues(metadata?: string | null): Record<string, unknown> {
  if (!metadata) return {}
  try {
    const value = JSON.parse(metadata)
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {}
  } catch {
    return {}
  }
}

export function CustomerUserSection({
  name,
  email,
  metadata,
  enabled,
}: {
  name: ReactNode
  email: ReactNode
  metadata?: string | null
  enabled: boolean
}) {
  const intl = useOptionalIntl()
  const people = usePermission(PERMISSIONS.PEOPLE_VIEW)
  const attributes = usePermission(PERMISSIONS.USER_ATTRIBUTE_VIEW)
  const allowed = people && attributes && !!metadata
  const { data: definitions = [] } = useQuery({
    queryKey: ['admin', 'userAttributes'],
    queryFn: async () =>
      (await import('@/lib/server/functions/user-attributes')).listUserAttributesFn(),
    enabled: allowed && enabled,
    staleTime: 60_000,
  })
  const rows: Row[] = [
    {
      label: intl.formatMessage({
        id: 'admin.shell.authorSelector.namePlaceholder',
        defaultMessage: 'Name',
      }),
      value: name,
    },
  ]
  if (email)
    rows.push({
      label: intl.formatMessage({ id: 'admin.shell.settingsNav.email', defaultMessage: 'Email' }),
      value: email,
    })
  if (allowed) rows.push(...visibleAttributes(readValues(metadata), definitions))
  return (
    <CustomerSection
      title={intl.formatMessage({ id: 'admin.shell.customerFields.user', defaultMessage: 'User' })}
      rows={rows}
    />
  )
}
