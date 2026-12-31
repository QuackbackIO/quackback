/**
 * The formatter classes that format a language with the app's own CLDR
 * data, registered with the `Intl` wrappers (see ../intl-calendar.ts). The
 * time zone data follows, so a date reads in the viewer's zone.
 */
import { registerShippedFormatters } from '../intl-calendar'
import { DateTimeFormat } from '@formatjs/intl-datetimeformat'
import { NumberFormat } from '@formatjs/intl-numberformat'
import RelativeTimeFormat from '@formatjs/intl-relativetimeformat'
import ListFormat from '@formatjs/intl-listformat'

registerShippedFormatters({ DateTimeFormat, NumberFormat, RelativeTimeFormat, ListFormat })
