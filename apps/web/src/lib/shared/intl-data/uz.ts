// Uzbek dates, numbers, relative times and lists, from the app's own CLDR data.
import './zones'
import '@formatjs/intl-datetimeformat/locale-data/uz.js'
import '@formatjs/intl-numberformat/locale-data/uz.js'
import '@formatjs/intl-relativetimeformat/locale-data/uz.js'
import '@formatjs/intl-listformat/locale-data/uz.js'
import { formatWithShippedData } from '../intl-calendar'

formatWithShippedData('uz')
