/**
 * A corner radius in the teammate's language, for the closed Font and shape
 * section and the Portal summary. Its own module, so the settings page's
 * summary card does not load the Font and shape section to name a radius.
 */
import type { IntlShape } from 'react-intl'
import { CORNER_STOPS } from '@/lib/shared/portal-customise/font-shape-names'

/** A corner radius named as its stop is, or in rem when it sits between stops. */
export function cornersWord(intl: IntlShape, rem: number): string {
  const stop = CORNER_STOPS.find((s) => Number(s.value) === rem)
  if (!stop) return `${rem}rem`
  return intl.formatMessage(
    {
      id: 'admin.settings.portal.fontShape.corners',
      defaultMessage: '{stop, select, sharp {Sharp} slight {Slight} soft {Soft} other {Round}}',
    },
    { stop: stop.label.toLowerCase() }
  )
}
