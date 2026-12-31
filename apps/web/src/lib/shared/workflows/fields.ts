import { ticketOptionName, type TicketFormField } from '@/lib/shared/tickets'
import type { SetFieldAction } from '@/lib/server/domains/workflows/workflow.schemas'

export function fieldTicketType(field: string) {
  return field.startsWith('ticket_type.') ? field.split('.')[1] : undefined
}

export const attributeFieldId = (key: string) => `workspace.${key}`
export const ticketFieldId = (typeId: string, key: string) => `ticket_type.${typeId}.${key}`

export function fieldTicketTypes(action: SetFieldAction) {
  const refs = action.value.kind === 'copy' ? [action.field, action.value.field] : [action.field]
  return refs.map(fieldTicketType).filter((id): id is string => !!id)
}

type Field = {
  id: string
  fieldType: string
  options: readonly { id: string }[] | null
  visibleToCustomer?: boolean
  form?: TicketFormField
}

export function canCopyField(source: Field, target: Field) {
  // An answer copied under an option's old name lands on its new one.
  const named = (id: string) => (target.form ? ticketOptionName(target.form, id) : id)
  const from = fieldTicketType(source.id)
  const to = fieldTicketType(target.id)
  return (
    source.id !== target.id &&
    source.fieldType === target.fieldType &&
    ((source.fieldType !== 'select' && source.fieldType !== 'multi_select') ||
      !!source.options?.some((option) =>
        target.options?.some((other) => other.id === named(option.id))
      )) &&
    (!from || !to || from === to) &&
    (!target.visibleToCustomer || !!source.visibleToCustomer)
  )
}
