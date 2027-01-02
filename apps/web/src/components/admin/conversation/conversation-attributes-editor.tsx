/**
 * The inbox detail panel's Attributes section: one typed inline editor per
 * live definition, for a conversation OR a ticket (unified inbox §3.5). Every
 * edit goes through the single teammate write path
 * (setConversationAttributeValueFn), which stores a { v, src: 'teammate', at }
 * envelope. Renders nothing while no definitions exist so the panel stays
 * clean for workspaces that haven't adopted attributes.
 */
import type { IntlShape } from 'react-intl'
import { attributeDay } from '@/lib/shared/conversation/date-rules'
import { useOptionalIntl } from '@/components/ui/use-optional-intl'
import { memo, useEffect, useRef, useState, type FocusEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ChevronDownIcon } from '@heroicons/react/24/solid'
import type { ConversationId, TicketId } from '@quackback/ids'
import { setConversationAttributeValueFn } from '@/lib/server/functions/conversation-attributes'
import {
  conversationAttributeQueries,
  type ConversationAttributeItem,
} from '@/lib/client/queries/conversation-attributes'
import { conversationKeys } from '@/lib/client/queries/conversation-keys'
import { inboxKeys, inboxQueries, ticketKeys } from '@/lib/client/queries/inbox'
import { isHiddenTicketLink, type ConversationTicketLink } from '@/lib/shared/inbox/items'
import { readAttributeValue } from '@/lib/shared/conversation/attribute-values'

/** The dual target this editor writes to — mirrors SetAttributeTarget. */
export type ConversationAttributesEditorTarget =
  { conversationId: ConversationId } | { ticketId: TicketId }
import { Badge } from '@/components/ui/badge'
import { MENU_LABEL } from '@/components/ui/menu'
import { useSetTicketFieldValue } from '@/lib/client/mutations/inbox'
import { ticketOptionName, type TicketFormField } from '@/lib/shared/tickets'
import { Textarea } from '@/components/ui/textarea'
import { Input } from '@/components/ui/input'
import { MOMENT_WITH_ZONE, useHydrated, useLocalDateFormatter } from '@/components/ui/local-date'
import { localMinutes, localMoment, savedMoment } from '@/lib/shared/moment'
import { cn } from '@/lib/shared/utils'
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
import { DetailRow as Row } from '@/components/shared/detail-row'
import { ticketAnswerLabel } from './inbox-labels'
import { toastError } from '@/lib/client/error-notice'

const NONE = ''

/** Human hint for where the current value came from. */
function provenanceTitle(intl: IntlShape, raw: unknown): string | undefined {
  const src = readAttributeValue(raw)?.src
  return src
    ? intl.formatMessage(
        {
          id: 'admin.inbox.conversationAttributesEditor.setBy',
          defaultMessage:
            'Set by {src, select, teammate {teammate} workflow {workflow} ai {ai} customer {customer} other {{src}}}',
        },
        { src }
      )
    : undefined
}

/** Commit-on-blur/Enter input (avoids a write per keystroke, or per digit of a year). */
function InlineValueInput({
  type,
  label,
  value,
  title,
  onCommit,
}: {
  type: 'text' | 'long_text' | 'number' | 'date' | 'datetime-local'
  label: string
  value: string
  title?: string
  onCommit: (next: string) => void
}) {
  const [draft, setDraft] = useState(value)
  const settled = useRef(value)
  // Re-sync when another writer (workflow, another agent) changes the value,
  // but never over something still being typed.
  useEffect(() => {
    const before = settled.current
    settled.current = value
    setDraft((typed) => (typed === before ? value : typed))
  }, [value])
  const commit = (e: FocusEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    // A half-typed number or date reads as empty. It must not clear the answer.
    if (e.target.validity.badInput) {
      e.target.value = value
      setDraft(value)
      return
    }
    // The clocks skip some times. Show the one that is saved instead.
    const next = type === 'datetime-local' ? localMinutes(localMoment(draft)) : draft
    if (draft && !next) return setDraft(value)
    setDraft(next)
    if (next === value) return
    settled.current = next
    onCommit(next)
  }
  if (type === 'long_text') {
    return (
      <Textarea
        aria-label={label}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Escape') setDraft(value)
        }}
        className="max-h-40 w-36 text-sm"
      />
    )
  }
  return (
    <Input
      aria-label={label}
      type={type}
      title={title}
      max={type === 'datetime-local' ? '9999-12-31T23:59' : undefined}
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') (e.target as HTMLInputElement).blur()
        if (e.key === 'Escape') setDraft(value)
      }}
      className={cn(
        'h-7 text-end',
        type === 'datetime-local' ? 'w-44 px-2 text-xs md:text-xs' : 'w-36 text-sm'
      )}
    />
  )
}

function AttributeEditor({
  definition,
  raw,
  onSet,
}: {
  definition: Pick<ConversationAttributeItem, 'label' | 'options'> & {
    fieldType: ConversationAttributeItem['fieldType'] | 'long_text'
    required?: boolean
  }
  raw: unknown
  onSet: (value: string | number | boolean | string[] | null) => void
}) {
  const intl = useOptionalIntl()
  const formatDate = useLocalDateFormatter()
  const hydrated = useHydrated()
  const value = readAttributeValue(raw)?.v
  switch (definition.fieldType) {
    case 'text':
    case 'long_text':
      return (
        <InlineValueInput
          type={definition.fieldType}
          label={definition.label}
          value={typeof value === 'string' ? value : ''}
          onCommit={(next) => onSet(next.trim() === '' ? null : next)}
        />
      )
    case 'number':
      return (
        <InlineValueInput
          type="number"
          label={definition.label}
          value={typeof value === 'number' ? String(value) : ''}
          onCommit={(next) => onSet(next.trim() === '' ? null : Number(next))}
        />
      )
    case 'checkbox':
      return <Switch checked={value === true} onCheckedChange={(checked) => onSet(checked)} />
    case 'date':
      return (
        <InlineValueInput
          type="date"
          label={definition.label}
          value={attributeDay(value) ?? ''}
          onCommit={(next) => onSet(next === '' ? null : next)}
        />
      )
    case 'date_time':
      return (
        <InlineValueInput
          type="datetime-local"
          label={definition.label}
          // The server cannot know the viewer's clock.
          value={hydrated ? localMinutes(value) : ''}
          title={formatDate(savedMoment(value), MOMENT_WITH_ZONE) || undefined}
          onCommit={(next) => onSet(localMoment(next))}
        />
      )
    case 'select': {
      const options = definition.options ?? []
      return (
        <Select
          value={typeof value === 'string' && value !== '' ? value : NONE}
          onValueChange={(next) => onSet(next === NONE ? null : next)}
        >
          <SelectTrigger aria-label={definition.label} size="sm" className="w-36">
            <SelectValue
              placeholder={intl.formatMessage({
                id: 'admin.inbox.conversationAttributesEditor.none',
                defaultMessage: 'None',
              })}
            />
          </SelectTrigger>
          <SelectContent>
            {!definition.required && (
              <SelectItem value={NONE}>
                {intl.formatMessage({
                  id: 'admin.inbox.conversationAttributesEditor.none',
                  defaultMessage: 'None',
                })}
              </SelectItem>
            )}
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
              className="inline-flex h-7 max-w-40 items-center gap-1 rounded-md px-2 text-sm hover:bg-muted"
            >
              <span className="truncate">
                {labels.length > 0
                  ? labels.join(', ')
                  : intl.formatMessage({
                      id: 'admin.inbox.conversationAttributesEditor.none',
                      defaultMessage: 'None',
                    })}
              </span>
              <ChevronDownIcon className="h-3 w-3 shrink-0 text-muted-foreground" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {options.map((o) => (
              <DropdownMenuCheckboxItem
                key={o.id}
                checked={selected.includes(o.id)}
                onCheckedChange={(checked) =>
                  onSet(checked ? [...selected, o.id] : selected.filter((id) => id !== o.id))
                }
              >
                {o.label}
              </DropdownMenuCheckboxItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      )
    }
  }
}

export function TicketFieldEditor({
  ticketId,
  field,
  value,
  onChanged,
}: {
  ticketId: TicketId
  field: TicketFormField
  value: unknown
  onChanged: () => void
}) {
  const intl = useOptionalIntl()
  const mutation = useSetTicketFieldValue()
  // A checkbox answer has three states: yes, no and unanswered.
  const checkbox = field.type === 'checkbox'
  const answer = typeof value === 'string' ? ticketOptionName(field, value) : value
  const options = checkbox
    ? [true, false]
        .filter((v) => v || !field.required)
        .map((v) => ({ id: String(v), label: ticketAnswerLabel(intl, v) }))
    : (field.options?.map((label) => ({ id: label, label })) ?? null)

  return (
    <AttributeEditor
      key={mutation.failureCount}
      definition={{
        label: field.label,
        fieldType: checkbox ? 'select' : field.type,
        options,
        required: field.required,
      }}
      raw={checkbox && typeof answer === 'boolean' ? String(answer) : answer}
      onSet={(next) => {
        if (Array.isArray(next)) return
        mutation.mutate(
          { ticketId, key: field.key, value: checkbox && next !== null ? next === 'true' : next },
          {
            onSuccess: onChanged,
            onError: (e) =>
              toastError(
                e,
                intl.formatMessage({
                  id: 'admin.inbox.conversationAttributesEditor.updateFailed',
                  defaultMessage: 'Failed to update attribute',
                })
              ),
          }
        )
      }}
    />
  )
}

export const ConversationAttributesEditor = memo(function ConversationAttributesEditor({
  target,
  customAttributes,
  legacyAttributeKeys,
  onChanged,
  enabled = true,
}: {
  target: ConversationAttributesEditorTarget
  customAttributes: Record<string, unknown>
  legacyAttributeKeys?: string[]
  onChanged: () => void
  /** Skip fetching while the panel is hidden (mirrors the sibling queries). */
  enabled?: boolean
}) {
  const intl = useOptionalIntl()
  const queryClient = useQueryClient()
  const { data: definitions } = useQuery({
    ...conversationAttributeQueries.live('ticketId' in target ? target.ticketId : undefined),
    enabled,
  })

  const setValue = useMutation({
    mutationFn: (input: { key: string; value: unknown }) =>
      setConversationAttributeValueFn({ data: { ...target, ...input } }),
    onSuccess: () => {
      if ('conversationId' in target) {
        const link = queryClient.getQueryData(
          inboxQueries.conversationTicketLink(target.conversationId).queryKey
        )
        if (link && !isHiddenTicketLink(link)) {
          void queryClient.invalidateQueries({ queryKey: ticketKeys.detail(link.id) })
        }
        void queryClient.invalidateQueries({
          queryKey: conversationKeys.agentThread(target.conversationId),
        })
      } else {
        void queryClient.invalidateQueries({ queryKey: ticketKeys.detail(target.ticketId) })
        // Only a conversation the viewer has opened can have a cached link.
        const links = queryClient.getQueriesData<ConversationTicketLink | null>({
          queryKey: inboxKeys.conversationTicketLinks(),
        })
        for (const [key, link] of links) {
          if (link && !isHiddenTicketLink(link) && link.id === target.ticketId) {
            void queryClient.invalidateQueries({
              queryKey: conversationKeys.agentThread(key.at(-1) as ConversationId),
            })
          }
        }
      }
      onChanged()
    },
    onError: (e) =>
      toastError(
        e,
        intl.formatMessage({
          id: 'admin.inbox.conversationAttributesEditor.updateFailed',
          defaultMessage: 'Failed to update attribute',
        })
      ),
  })

  if (!definitions || definitions.length === 0) return null

  return (
    <div className="space-y-4 border-t border-border/30 pt-4">
      <span className={MENU_LABEL}>
        {intl.formatMessage({
          id: 'admin.inbox.conversationAttributesEditor.attributes',
          defaultMessage: 'Attributes',
        })}
      </span>
      {definitions.map((def) => {
        const stored = customAttributes[def.key]
        const raw =
          'ticketId' in target &&
          !readAttributeValue(stored)?.src &&
          !legacyAttributeKeys?.includes(def.key)
            ? undefined
            : stored
        const isAiSet = readAttributeValue(raw)?.src === 'ai'
        return (
          <div key={def.id} title={isAiSet ? undefined : provenanceTitle(intl, raw)}>
            <Row label={def.label} align="center">
              <div className="flex items-center gap-1.5">
                {isAiSet && (
                  <Badge
                    variant="secondary"
                    className="h-5 px-1.5 text-xs"
                    title={intl.formatMessage({
                      id: 'admin.inbox.conversationAttributesEditor.setByAi',
                      defaultMessage: 'Set by AI',
                    })}
                  >
                    {intl.formatMessage({
                      id: 'admin.inbox.conversationAttributesEditor.aiBadge',
                      defaultMessage: 'AI',
                    })}
                  </Badge>
                )}
                <AttributeEditor
                  key={setValue.variables?.key === def.key ? setValue.failureCount : 0}
                  definition={def}
                  raw={raw}
                  onSet={(value) => setValue.mutate({ key: def.key, value })}
                />
              </div>
            </Row>
          </div>
        )
      })}
    </div>
  )
})
