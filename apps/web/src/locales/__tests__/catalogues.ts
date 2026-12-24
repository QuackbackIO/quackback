/**
 * Every catalogue on disk, for tests that read them all. Derived from the
 * files rather than SUPPORTED_LOCALES, so a catalogue that is not wired in
 * yet is still checked.
 */
const modules = import.meta.glob('../*.json', { eager: true, import: 'default' })

export const CATALOGUES: Readonly<Record<string, Record<string, string>>> = Object.fromEntries(
  Object.entries(modules).map(([path, catalogue]) => [
    /([^/]+)\.json$/.exec(path)?.[1] ?? path,
    catalogue as Record<string, string>,
  ])
)

/**
 * Compares found problems with a baseline of known ones (`{ locale: [key] }`):
 * a problem the baseline does not list is new, and a listed one that no
 * longer occurs is stale and should leave the baseline.
 */
export function againstBaseline(
  found: Readonly<Record<string, readonly string[]>>,
  baseline: Readonly<Record<string, readonly string[]>>
): { added: string[]; stale: string[] } {
  const added: string[] = []
  const stale: string[] = []
  for (const [locale, keys] of Object.entries(found)) {
    const known = new Set(baseline[locale] ?? [])
    for (const key of keys) if (!known.has(key)) added.push(`${locale} ${key}`)
  }
  for (const [locale, keys] of Object.entries(baseline)) {
    const now = new Set(found[locale] ?? [])
    for (const key of keys) if (!now.has(key)) stale.push(`${locale} ${key}`)
  }
  return { added, stale }
}
