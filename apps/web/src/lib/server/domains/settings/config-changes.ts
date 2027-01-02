import { isDeepStrictEqual } from 'node:util'

export interface ConfigChange {
  path: string
  from: unknown
  to: unknown
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/**
 * The leaf values that differ between two stored configs, by dotted path.
 * Arrays are compared as one value; a missing value reads as null.
 */
export function configChanges(from: unknown, to: unknown, path: string): ConfigChange[] {
  if (isDeepStrictEqual(from, to)) return []
  if (isObject(from) && isObject(to)) {
    const keys = [...new Set([...Object.keys(from), ...Object.keys(to)])].sort()
    return [...keys].flatMap((key) => configChanges(from[key], to[key], `${path}.${key}`))
  }
  return [{ path, from: from ?? null, to: to ?? null }]
}
