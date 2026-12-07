/**
 * Prints the shared Intl samples formatted in every product language by the
 * app's helpers, as the server (Bun) renders them (with the formatting data
 * the server ships, see src/lib/shared/intl-data), as JSON keyed by locale.
 * Run by LANG-TOOL-6.
 */
import '../../src/lib/shared/intl-calendar-install'
import '../../src/lib/shared/intl-data/all'
import { SUPPORTED_LOCALES } from '../../src/lib/shared/i18n'
import { formatNumberIn } from '../../src/components/ui/format-number'
import { getShortTimeAgo, getTimeAgo } from '../../src/components/ui/time-ago'
import { INTL_SAMPLES } from '../support/intl-samples'

const out: Record<string, string[]> = {}
for (const locale of SUPPORTED_LOCALES) {
  out[locale] = INTL_SAMPLES.map((sample) => {
    switch (sample.kind) {
      case 'number':
        return formatNumberIn(locale, sample.value, sample.options)
      case 'ago':
        return getTimeAgo(new Date(Date.now() + sample.ms), locale)
      case 'agoShort':
        return getShortTimeAgo(new Date(Date.now() + sample.ms), locale)
      case 'now':
        return getTimeAgo(new Date(), locale)
    }
  })
}
process.stdout.write(JSON.stringify(out))
