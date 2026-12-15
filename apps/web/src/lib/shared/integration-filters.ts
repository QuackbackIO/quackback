import type { IntegrationCategory } from './integration-types'

// The router loads validators eagerly. Keep React and catalogue metadata
// in the directory chunk.
const categories: readonly IntegrationCategory[] = [
  'notifications',
  'issue_tracking',
  'support_crm',
  'user_data',
  'automation',
]
export interface DirectoryFilters {
  appSearch?: string
  appCategory?: IntegrationCategory
}

export function directoryFilters(raw: Record<string, unknown>): DirectoryFilters {
  const { appSearch, appCategory } = raw
  return {
    appSearch: typeof appSearch === 'string' ? appSearch : undefined,
    appCategory:
      typeof appCategory === 'string' && categories.includes(appCategory as IntegrationCategory)
        ? (appCategory as IntegrationCategory)
        : undefined,
  }
}
