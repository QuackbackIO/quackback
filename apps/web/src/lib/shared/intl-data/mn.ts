// Mongolian dates, numbers, relative times and lists, from the app's own CLDR data.
import './zones'
import '@formatjs/intl-datetimeformat/locale-data/mn.js'
import '@formatjs/intl-numberformat/locale-data/mn.js'
import '@formatjs/intl-relativetimeformat/locale-data/mn.js'
import '@formatjs/intl-listformat/locale-data/mn.js'
import { formatWithShippedData } from '../intl-calendar'

formatWithShippedData('mn')
