// Bosnian dates, numbers, relative times and lists, from the app's own CLDR data.
import './zones'
import '@formatjs/intl-datetimeformat/locale-data/bs.js'
import '@formatjs/intl-numberformat/locale-data/bs.js'
import '@formatjs/intl-relativetimeformat/locale-data/bs.js'
import '@formatjs/intl-listformat/locale-data/bs.js'
import { formatWithShippedData } from '../intl-calendar'

formatWithShippedData('bs')
