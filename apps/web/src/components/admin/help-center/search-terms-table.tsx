import { FormattedMessage, useIntl } from 'react-intl'
import { useQuery } from '@tanstack/react-query'
import { MagnifyingGlassIcon } from '@heroicons/react/24/outline'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { Badge } from '@/components/ui/badge'
import { Skeleton } from '@/components/ui/skeleton'
import { useFormatNumber } from '@/components/ui/format-number'
import { EmptyState } from '@/components/shared/empty-state'
import { TimeAgo } from '@/components/ui/time-ago'
import { helpCenterQueries } from '@/lib/client/queries/help-center'

/**
 * Most-searched visitor queries over the trailing 30 days, ranked by volume.
 * Terms whose searches all missed are flagged -- those are the articles
 * visitors looked for and never found.
 */
export function SearchTermsTable({ onDraft }: { onDraft?: (term: string) => void } = {}) {
  const intl = useIntl()
  const formatNumber = useFormatNumber()
  const { data: rows, isLoading } = useQuery(helpCenterQueries.searchTerms())

  return (
    <div className="rounded-xl border border-border/50 bg-card overflow-hidden">
      <div className="flex items-center gap-2 px-4 py-2.5 border-b border-border/50">
        <span className="text-[11px] font-semibold text-muted-foreground">
          <FormattedMessage
            id="admin.helpCenter.searchTermsTable.visitorSearchTerms"
            defaultMessage="Visitor search terms"
          />
        </span>
        {!isLoading && rows && rows.length > 0 && (
          <span className="text-xs text-muted-foreground ms-auto shrink-0">
            <FormattedMessage
              id="admin.helpCenter.searchTermsTable.termCount"
              defaultMessage={'{count, plural, one {# term} other {# terms}}, last 30 days'}
              values={{ count: rows.length }}
            />
          </span>
        )}
      </div>

      {isLoading ? (
        <div className="p-4 space-y-3">
          {Array.from({ length: 4 }).map((_, i) => (
            <Skeleton key={i} className="h-8 w-full" />
          ))}
        </div>
      ) : !rows || rows.length === 0 ? (
        <div className="px-4 py-8">
          <EmptyState
            icon={MagnifyingGlassIcon}
            title={intl.formatMessage({
              id: 'admin.helpCenter.searchTermsTable.noSearchesYet',
              defaultMessage: 'No searches yet',
            })}
            description={intl.formatMessage({
              id: 'admin.helpCenter.searchTermsTable.visitorSearchTermsShow',
              defaultMessage:
                'Visitor search terms show up here once users start searching your help center.',
            })}
          />
        </div>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>
                <FormattedMessage
                  id="admin.helpCenter.searchTermsTable.query"
                  defaultMessage="Query"
                />
              </TableHead>
              <TableHead className="text-end">
                <FormattedMessage
                  id="admin.helpCenter.searchTermsTable.searches"
                  defaultMessage="Searches"
                />
              </TableHead>
              <TableHead className="text-end">
                <FormattedMessage
                  id="admin.helpCenter.searchTermsTable.noResults"
                  defaultMessage="No results"
                />
              </TableHead>
              <TableHead className="text-end">
                <FormattedMessage
                  id="admin.helpCenter.searchTermsTable.lastSearched"
                  defaultMessage="Last searched"
                />
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((row) => {
              const alwaysMisses = row.zeroResultSearches === row.searches
              return (
                <TableRow key={row.normalizedQuery} className="text-[13px]">
                  <TableCell className="max-w-xs">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="truncate font-medium text-foreground" dir="auto">
                        {row.term}
                      </span>
                      {alwaysMisses && (
                        <Badge
                          size="sm"
                          variant="warning"
                          data-testid={`search-term-no-results-${row.normalizedQuery}`}
                          className="shrink-0"
                        >
                          <FormattedMessage
                            id="admin.helpCenter.searchTermsTable.noResults2"
                            defaultMessage="No results"
                          />
                        </Badge>
                      )}
                    </div>
                    {!!row.zeroResultSearches && (
                      <div className="mt-1 flex items-center gap-2">
                        <span className="h-1.5 w-16 rounded-full bg-muted" aria-hidden="true">
                          <span
                            className="block h-full rounded-full bg-primary"
                            style={{ width: `${(100 * row.zeroResultSearches) / row.searches}%` }}
                          />
                        </span>
                        <span className="text-xs text-muted-foreground">
                          <FormattedMessage
                            id="admin.helpCenter.misses.missed"
                            defaultMessage="{missed} of {total} missed"
                            values={{ missed: row.zeroResultSearches, total: row.searches }}
                          />
                        </span>
                        {onDraft && (
                          <button
                            type="button"
                            className="text-xs font-medium hover:underline"
                            onClick={() => onDraft(row.term.slice(0, 120))}
                          >
                            <FormattedMessage
                              id="admin.helpCenter.misses.start"
                              defaultMessage="Start an article"
                            />
                          </button>
                        )}
                      </div>
                    )}
                  </TableCell>
                  <TableCell className="text-end tabular-nums text-foreground">
                    {formatNumber(row.searches)}
                  </TableCell>
                  <TableCell
                    className="text-end tabular-nums text-muted-foreground"
                    data-testid={`search-term-misses-${row.normalizedQuery}`}
                  >
                    {row.zeroResultSearches > 0 ? formatNumber(row.zeroResultSearches) : '-'}
                  </TableCell>
                  <TableCell className="text-end text-muted-foreground">
                    <TimeAgo date={row.lastSearchedAt} />
                  </TableCell>
                </TableRow>
              )
            })}
          </TableBody>
        </Table>
      )}
    </div>
  )
}
