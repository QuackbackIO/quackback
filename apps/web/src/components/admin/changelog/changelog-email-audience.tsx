/**
 * Under the send switch: who the publish email reaches, by the language each
 * email is written in, and which languages get the entry's own text for want
 * of a published version. Counted by the server from the send's own
 * recipient chain, for the targeting as it stands in the editor.
 */
import { Children } from 'react'
import { FormattedMessage, useIntl } from 'react-intl'
import { useQuery } from '@tanstack/react-query'
import type { ChangelogId, SegmentId } from '@quackback/ids'
import { previewChangelogEmailAudienceFn } from '@/lib/server/functions/changelog-translations'
import { changelogLanguageName as languageName } from '@/components/shared/changelog-language'

export function ChangelogEmailAudience({
  entryId,
  segmentIds,
}: {
  entryId: ChangelogId
  segmentIds: SegmentId[]
}) {
  const intl = useIntl()
  const { data } = useQuery({
    queryKey: ['changelog', 'emailAudience', entryId, [...segmentIds].sort()],
    queryFn: () => previewChangelogEmailAudienceFn({ data: { entryId, segmentIds } }),
    staleTime: 30_000,
  })
  if (!data) return null
  if (data.total === 0) {
    return (
      <p className="text-xs text-muted-foreground" data-testid="changelog-email-audience">
        <FormattedMessage
          id="admin.changelog.emailAudience.none"
          defaultMessage="No subscribers to email yet."
        />
      </p>
    )
  }
  const own = languageName(data.ownLocale)
  const parts = data.languages.map((l) =>
    l.hasVersion
      ? intl.formatMessage(
          { id: 'admin.changelog.emailAudience.language', defaultMessage: '{language} {count}' },
          { language: languageName(l.locale), count: l.count }
        )
      : intl.formatMessage(
          {
            id: 'admin.changelog.emailAudience.languageFallback',
            defaultMessage: '{language} {count} (no version yet, gets {own})',
          },
          { language: languageName(l.locale), count: l.count, own }
        )
  )
  // Keep the locale's list separators in the accessible text while each
  // language gets its own visual row.
  const rows = parts.map((part, i) => {
    const lang = data.languages[i]!
    return (
      <span className="flex items-center gap-2" key={lang.locale}>
        <span className="w-16 shrink-0 rounded bg-muted h-1.5" aria-hidden="true">
          <span
            className={
              lang.hasVersion
                ? 'block h-full rounded bg-primary'
                : 'block h-full rounded bg-warning'
            }
            style={{ width: `${(100 * lang.count) / data.total}%` }}
          />
        </span>
        {part}
      </span>
    )
  })
  return (
    <p className="text-xs text-muted-foreground" data-testid="changelog-email-audience">
      <FormattedMessage
        id="admin.changelog.emailAudience.summary"
        defaultMessage="{count, plural, one {Email to # subscriber:} other {Email to # subscribers:}} {languages}"
        values={{
          count: data.total,
          languages: (
            <span className="mt-1 grid gap-1">
              {Children.map(intl.formatList(rows, { type: 'unit', style: 'short' }), (part) =>
                typeof part === 'string' ? <span className="sr-only">{part}</span> : part
              )}
            </span>
          ),
        }}
      />
    </p>
  )
}
