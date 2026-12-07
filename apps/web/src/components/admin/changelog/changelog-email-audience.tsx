/**
 * Under the send switch: who the publish email reaches, by the language each
 * email is written in, and which languages get the entry's own text for want
 * of a published version. Counted by the server from the send's own
 * recipient chain, for the targeting as it stands in the editor.
 */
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
  return (
    <p className="text-xs text-muted-foreground" data-testid="changelog-email-audience">
      <FormattedMessage
        id="admin.changelog.emailAudience.summary"
        defaultMessage="{count, plural, one {Email to # subscriber:} other {Email to # subscribers:}} {languages}"
        values={{
          count: data.total,
          languages: intl.formatList(parts, { type: 'unit', style: 'short' }),
        }}
      />
    </p>
  )
}
