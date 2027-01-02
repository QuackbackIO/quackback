/**
 * Typed value input for a conversation attribute, driven by its definition:
 * text/number/date inputs, a checkbox switch, and option pickers for
 * select/multi_select (option IDS are the stored values). Shared by the macro
 * editor and the workflow canvas so both author the same JSON the domain
 * writer validates. Emits null for "no value" (the writer treats it as unset).
 */
import { lazy, Suspense } from 'react'
import { attributeDay } from '@/lib/shared/conversation/date-rules'
import { useOptionalIntl } from '@/components/ui/use-optional-intl'
import { ChevronDownIcon } from '@heroicons/react/24/solid'
import type { ConversationAttributeItem } from '@/lib/client/queries/conversation-attributes'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { cn } from '@/lib/shared/utils'

const DateTimeInput = lazy(() => import('@/components/ui/date-time-input'))

const NONE = '__none__'

/** The JSON value shapes the input emits (null = no value / unset). */
export type AttributeInputValue = string | number | boolean | string[] | null

export function AttributeValueInput({
  definition,
  value,
  onChange,
  label,
  className,
}: {
  definition: Pick<ConversationAttributeItem, 'fieldType' | 'options'>
  value: unknown
  onChange: (value: AttributeInputValue) => void
  /** The field's name for assistive tech, when no visible label is tied to it. */
  label?: string
  className?: string
}) {
  const intl = useOptionalIntl()
  switch (definition.fieldType) {
    case 'text':
      return (
        <Input
          aria-label={label}
          value={typeof value === 'string' ? value : ''}
          onChange={(e) => onChange(e.target.value === '' ? null : e.target.value)}
          placeholder={intl.formatMessage({
            id: 'admin.shell.attributeValueInput.value',
            defaultMessage: 'Value',
          })}
          className={cn('h-8 text-sm', className)}
        />
      )
    case 'number':
      return (
        <Input
          aria-label={label}
          type="number"
          value={typeof value === 'number' ? String(value) : ''}
          onChange={(e) => onChange(e.target.value === '' ? null : Number(e.target.value))}
          placeholder="0"
          className={cn('h-8 text-sm', className)}
        />
      )
    case 'checkbox':
      return (
        <div className={cn('flex h-8 items-center', className)}>
          <Switch
            aria-label={label}
            checked={value === true}
            onCheckedChange={(checked) => onChange(checked)}
          />
        </div>
      )
    case 'date':
      return (
        <Input
          aria-label={label}
          type="date"
          value={attributeDay(value) ?? ''}
          onChange={(e) => onChange(e.target.value === '' ? null : e.target.value)}
          className={cn('h-8 text-sm', className)}
        />
      )
    case 'date_time':
      return (
        <Suspense fallback={<div className={cn('h-8', className)} />}>
          <DateTimeInput
            aria-label={label}
            value={value}
            onChange={(moment) => onChange(moment || null)}
            className={cn('h-8', className)}
          />
        </Suspense>
      )
    case 'select': {
      const options = definition.options ?? []
      return (
        <Select
          value={typeof value === 'string' && value !== '' ? value : NONE}
          onValueChange={(next) => onChange(next === NONE ? null : next)}
        >
          <SelectTrigger size="sm" aria-label={label} className={cn('text-sm', className)}>
            <SelectValue
              placeholder={intl.formatMessage({
                id: 'admin.shell.attributeValueInput.chooseValue',
                defaultMessage: 'Choose value',
              })}
            />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={NONE}>
              {intl.formatMessage({
                id: 'admin.shell.attributeValueInput.none',
                defaultMessage: 'None',
              })}
            </SelectItem>
            {options.map((o) => (
              <SelectItem key={o.id} value={o.id} title={o.description ?? undefined}>
                {o.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )
    }
    case 'multi_select': {
      const options = definition.options ?? []
      const selected = Array.isArray(value) ? (value as string[]) : []
      const labels = options.filter((o) => selected.includes(o.id)).map((o) => o.label)
      return (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              aria-label={label && [label, ...labels].join(', ')}
              className={cn(
                'inline-flex h-8 items-center justify-between gap-1 rounded-md border border-input bg-transparent px-2.5 text-sm shadow-xs hover:bg-muted',
                className
              )}
            >
              <span className="truncate">
                {labels.length > 0
                  ? labels.join(', ')
                  : intl.formatMessage({
                      id: 'admin.shell.attributeValueInput.chooseValues',
                      defaultMessage: 'Choose values',
                    })}
              </span>
              <ChevronDownIcon className="h-3 w-3 shrink-0 text-muted-foreground" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start">
            {options.map((o) => (
              <DropdownMenuCheckboxItem
                key={o.id}
                checked={selected.includes(o.id)}
                onCheckedChange={(checked) => {
                  const next = checked ? [...selected, o.id] : selected.filter((id) => id !== o.id)
                  onChange(next.length === 0 ? null : next)
                }}
              >
                {o.label}
              </DropdownMenuCheckboxItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      )
    }
    default:
      return null
  }
}
