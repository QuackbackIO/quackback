import { useIntl } from 'react-intl'

/** "12 created, 3 updated, 1 skipped": an import run's counts, the zero ones left out. */
export function RunTotals({
  totals,
}: {
  totals: { created: number; updated: number; skipped: number }
}) {
  const intl = useIntl()
  const parts = [
    intl.formatMessage(
      { id: 'admin.settings.imports.totals.created', defaultMessage: '{count} created' },
      { count: totals.created }
    ),
  ]
  if (totals.updated > 0) {
    parts.push(
      intl.formatMessage(
        { id: 'admin.settings.imports.totals.updated', defaultMessage: '{count} updated' },
        { count: totals.updated }
      )
    )
  }
  if (totals.skipped > 0) {
    parts.push(
      intl.formatMessage(
        { id: 'admin.settings.imports.totals.skipped', defaultMessage: '{count} skipped' },
        { count: totals.skipped }
      )
    )
  }
  return <>{intl.formatList(parts, { type: 'unit' })}</>
}
