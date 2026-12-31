import type { FieldSort } from '@/lib/shared/conversation/field-sort'
import type { TicketRuleType } from './field-rule-controls'

export interface SortAttribute {
  key: string
  label: string
  fieldType: string
}

export function fieldSortOptions(attributes: SortAttribute[], ticketTypes: TicketRuleType[]) {
  const options: { value: FieldSort; label: string }[] = []
  function add(source: string, key: string, label: string) {
    options.push(
      { value: `asc:${source}:${key}`, label: `${label} ↑` },
      { value: `desc:${source}:${key}`, label: `${label} ↓` }
    )
  }
  for (const field of attributes) {
    if (field.fieldType !== 'multi_select') add('attribute', field.key, field.label)
  }
  for (const type of ticketTypes) {
    for (const field of type.fields) add(type.id, field.key, `${type.name} / ${field.label}`)
  }
  return options
}
