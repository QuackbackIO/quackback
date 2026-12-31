/**
 * The Incidents page: what is open (and what needs a decision) in a card at
 * the top, then Past incidents. One search box filters both. `?view=open`
 * opens it at the top and `?view=all` scrolls to Past incidents, so links to
 * either old tab still land in the right place.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { useIntl } from 'react-intl'
import { PageHeader } from '@/components/shared/page-header'
import { SearchInput, useDebouncedSearch } from '@/components/shared/search-input'
import { ReportIncidentDialog } from '../status-report-incident-dialog'
import { IncidentsOpenView } from './incidents-open-view'
import { IncidentsHistoryView } from './incidents-history-view'

export function IncidentsView({ view }: { view: 'open' | 'all' }) {
  const intl = useIntl()
  const [search, setSearch] = useState<string | undefined>(undefined)
  const { value, setValue } = useDebouncedSearch({ externalValue: search, onChange: setSearch })
  const topRef = useRef<HTMLDivElement>(null)
  const pastRef = useRef<HTMLHeadingElement>(null)
  const [openSettled, setOpenSettled] = useState(false)
  const [pastSettled, setPastSettled] = useState(false)
  const onOpenSettled = useCallback(() => setOpenSettled(true), [])
  const onPastSettled = useCallback(() => setPastSettled(true), [])
  const settled = openSettled && pastSettled
  const scrolledFor = useRef<'open' | 'all' | null>(null)

  // Once both lists have their height, and once per change of `view` (never on a refetch).
  useEffect(() => {
    if (!settled || scrolledFor.current === view) return
    const first = scrolledFor.current === null
    scrolledFor.current = view
    if (view === 'all') pastRef.current?.scrollIntoView({ block: 'start' })
    else if (!first) topRef.current?.scrollIntoView({ block: 'start' })
  }, [settled, view])

  return (
    <div ref={topRef} className="max-w-5xl w-full space-y-6 px-6 pt-4 pb-8">
      <PageHeader
        title={intl.formatMessage({
          id: 'admin.status.nav.incidents',
          defaultMessage: 'Incidents',
        })}
        actions={<ReportIncidentDialog />}
      />
      <IncidentsOpenView search={search} onSettled={onOpenSettled} />
      <IncidentsHistoryView
        search={search}
        headingRef={pastRef}
        onSettled={onPastSettled}
        searchBox={
          <SearchInput
            value={value}
            onChange={setValue}
            placeholder={intl.formatMessage({
              id: 'admin.status.incidents.search',
              defaultMessage: 'Search incidents…',
            })}
          />
        }
      />
    </div>
  )
}
