/**
 * Where a probed monitor is checked from, as New monitor edits it: Checked
 * from (every location by default) and Down when X of Y locations fail (a
 * majority by default). Shown only when the plan allows more than one
 * location and more than one exists, the same rule the server applies.
 */
export interface LocationOption {
  id: string
  label: string
}

/** How many locations a monitor can use: every location, or the plan's number when lower. */
export function usableLocations(count: number, maxLocations: number | null): number {
  return maxLocations === null ? count : Math.min(count, maxLocations)
}

/** Whether the form offers locations at all. */
export function locationsOffered(
  locations: readonly LocationOption[],
  maxLocations: number | null
): boolean {
  return usableLocations(locations.length, maxLocations) > 1
}

/** A majority of `count` locations: 1 of 1, 2 of 2, 2 of 3, 3 of 4. */
export function majorityOf(count: number): number {
  return Math.floor(count / 2) + 1
}

/**
 * Mirror the server's assignedSourceIds for display. The stored null follows
 * the available locations as the plan changes. Keep it in the form until a
 * teammate explicitly changes the selection.
 */
export function effectiveCheckSources(
  stored: readonly string[] | null,
  locations: readonly LocationOption[],
  maxLocations: number | null
): string[] | null {
  const ids = locations.map((location) => location.id)
  if (stored === null && (maxLocations === null || ids.length <= maxLocations)) return null
  const available = new Set(ids)
  const selected = stored === null ? ids : [...new Set(stored)].filter((id) => available.has(id))
  return maxLocations === null ? selected : selected.slice(0, Math.max(1, maxLocations))
}

/** The locations a choice checks from, in the order they are listed. */
export function chosenLocations(
  checkSources: readonly string[] | null,
  locations: readonly LocationOption[]
): LocationOption[] {
  if (checkSources === null) return [...locations]
  const chosen = new Set(checkSources)
  return locations.filter((l) => chosen.has(l.id))
}

/**
 * Toggle one location. Every location checked again reads as null, so the
 * monitor follows locations added later; the last one cannot be unchecked.
 */
export function toggleLocation(
  checkSources: readonly string[] | null,
  locations: readonly LocationOption[],
  id: string,
  on: boolean
): string[] | null {
  const current = chosenLocations(checkSources, locations).map((l) => l.id)
  const next = on ? [...new Set([...current, id])] : current.filter((x) => x !== id)
  if (next.length === 0) return [...current]
  const ordered = locations.filter((l) => next.includes(l.id)).map((l) => l.id)
  return ordered.length === locations.length ? null : ordered
}

/** X in Down when X of Y fail: the stored number, kept within 1 to Y, or a majority. */
export function effectiveQuorum(downQuorum: number | null, assigned: number): number {
  if (downQuorum === null) return majorityOf(assigned)
  return Math.min(assigned, Math.max(1, downQuorum))
}
