/** The bulk bar's Field menu: one field, its new value, Apply or Clear. Loaded
 *  when the menu first opens, so the inbox page does not carry it. */
import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { BulkFieldControl } from '@/components/admin/conversation/bulk-action-bar'
import {
  AttributeValueInput,
  type AttributeInputValue,
} from '@/components/admin/conversation/attribute-value-input'
import { Button } from '@/components/ui/button'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { useOptionalIntl } from '@/components/ui/use-optional-intl'
import { conversationAttributeQueries } from '@/lib/client/queries/conversation-attributes'
import { liveTicketFields, ticketDefinition } from '@/lib/shared/tickets'
import { MESSAGES } from './bulk-action-bar-messages'

export default function BulkFieldPicker({
  ticketFields,
  ticketId,
  onApply,
}: Omit<BulkFieldControl, 'disabled'>) {
  const intl = useOptionalIntl()
  const { data: attributes = [] } = useQuery(conversationAttributeQueries.live(ticketId))
  const [chosen, setChosen] = useState<string | null>(null)
  const [value, setValue] = useState<AttributeInputValue>(null)

  // A field and an attribute can share a key, so the menu tells them apart.
  const choices = [
    ...liveTicketFields(ticketFields).map((field) => ({
      id: `field:${field.key}`,
      target: { kind: 'field' as const, key: field.key },
      label: field.label,
      required: field.required,
      definition: ticketDefinition(field),
    })),
    ...attributes.map((attribute) => ({
      id: `attribute:${attribute.key}`,
      target: { key: attribute.key },
      label: attribute.label,
      required: false,
      definition: attribute,
    })),
  ]
  const choice = choices.find(({ id }) => id === chosen)
  const next = choice?.definition.fieldType === 'checkbox' ? value === true : value

  return (
    <form
      className="flex flex-col gap-2"
      onSubmit={(event) => {
        event.preventDefault()
        if (choice && next !== null) onApply({ ...choice.target, value: next })
      }}
    >
      <Select
        value={chosen}
        onValueChange={(id) => {
          setChosen(id)
          setValue(null)
        }}
      >
        <SelectTrigger
          size="sm"
          aria-label={intl.formatMessage(MESSAGES.chooseField)}
          className="w-full text-sm"
        >
          <SelectValue placeholder={intl.formatMessage(MESSAGES.chooseField)}>
            {choice?.label}
          </SelectValue>
        </SelectTrigger>
        <SelectContent>
          {choices.map(({ id, label }) => (
            <SelectItem key={id} value={id}>
              {label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {choice && (
        <>
          <AttributeValueInput
            key={choice.id}
            definition={choice.definition}
            value={value}
            onChange={setValue}
            label={choice.label}
            className="w-full"
          />
          <div className="flex justify-end gap-1">
            {!choice.required && (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => onApply({ ...choice.target, value: null })}
              >
                {intl.formatMessage(MESSAGES.clear)}
              </Button>
            )}
            <Button type="submit" size="sm" disabled={next === null}>
              {intl.formatMessage(MESSAGES.apply)}
            </Button>
          </div>
        </>
      )}
    </form>
  )
}
