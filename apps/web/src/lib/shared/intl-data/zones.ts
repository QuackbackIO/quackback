// Every IANA time zone, registered after the classes (./formatters) so it
// reaches the shipped DateTimeFormat, which then defaults to the runtime's zone.
import './formatters'
import '@formatjs/intl-datetimeformat/add-all-tz.js'
import { DateTimeFormat } from '@formatjs/intl-datetimeformat'
import { RUNTIME_TIME_ZONE } from '../intl-calendar'

DateTimeFormat.__setDefaultTimeZone(RUNTIME_TIME_ZONE)
