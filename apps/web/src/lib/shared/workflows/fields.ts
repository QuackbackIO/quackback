import type { SetFieldAction } from '@/lib/server/domains/workflows/workflow.schemas'

export function fieldTicketType(field: string) {
  return field.startsWith('ticket_type.') ? field.split('.')[1] : undefined
}

export function fieldTicketTypes(action: SetFieldAction) {
  const refs = action.value.kind === 'copy' ? [action.field, action.value.field] : [action.field]
  return refs.map(fieldTicketType).filter((id): id is string => !!id)
}

type Field = {
  id: string
  fieldType: string
  options: readonly { id: string }[] | null
  visibleToCustomer?: boolean
}

export function canCopyField(source: Field, target: Field) {
  const from = fieldTicketType(source.id)
  const to = fieldTicketType(target.id)
  return (
    source.id !== target.id &&
    source.fieldType === target.fieldType &&
    ((source.fieldType !== 'select' && source.fieldType !== 'multi_select') ||
      !!source.options?.some((option) =>
        target.options?.some((other) => other.id === option.id)
      )) &&
    (!from || !to || from === to) &&
    (!target.visibleToCustomer || !!source.visibleToCustomer)
  )
}
