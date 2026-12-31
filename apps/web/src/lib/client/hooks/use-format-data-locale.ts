import { useEffect, useState } from 'react'
import { formatDataReady, loadFormatData } from '@/lib/shared/intl-data'

/**
 * The locale to format in: `locale` once its shipped formatting data is
 * loaded (at once for most languages), and until then the locale before it.
 * A provider handed a language before its data would cache formatters built
 * without it.
 */
export function useFormatDataLocale<T extends string>(locale: T): T {
  const [ready, setReady] = useState<T>(locale)
  const now = formatDataReady(locale)
  useEffect(() => {
    if (now) {
      setReady(locale)
      return
    }
    let cancelled = false
    loadFormatData(locale)
      .catch(() => undefined)
      .then(() => {
        if (!cancelled) setReady(locale)
      })
    return () => {
      cancelled = true
    }
  }, [locale, now])
  return now ? locale : ready
}
