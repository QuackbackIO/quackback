import type { StatusComponentsAdmin } from '@/lib/client/queries/status'
import type { StatusIncidentImpact } from './status-admin-colors'

/** Every service on the page, grouped or not, for the template form's checklist. */
export function flattenComponents(data: StatusComponentsAdmin | undefined) {
  if (!data) return []
  const flat: Array<{ id: string; name: string }> = []
  for (const group of data.groups)
    for (const c of group.components) flat.push({ id: c.id, name: c.name })
  for (const c of data.ungrouped) flat.push({ id: c.id, name: c.name })
  return flat
}

export interface TemplateFormValues {
  name: string
  title: string
  body: string
  impact: StatusIncidentImpact
  componentIds: string[]
}

export const EMPTY_TEMPLATE: TemplateFormValues = {
  name: '',
  title: '',
  body: '',
  impact: 'minor',
  componentIds: [],
}
