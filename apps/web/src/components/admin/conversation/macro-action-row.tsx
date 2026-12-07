import { useIntl } from 'react-intl'
import { TrashIcon } from '@heroicons/react/24/outline'
import type { MacroAction } from '@/lib/shared/db-types'
import type { ConversationAttributeItem } from '@/lib/client/queries/conversation-attributes'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { AttributeValueInput } from './attribute-value-input'
import {
  ACTION_LABELS,
  ACTION_TYPES,
  PRIORITIES,
  PRIORITY_LABELS,
  SNOOZE_LABELS,
  SNOOZE_PRESETS,
  defaultAction,
  type OfferedActionType,
} from './macro-words'

type Choice = { id: string; name: string | null }

/** One bundled action in the macro editor: its kind, then what it needs. */
export function MacroActionRow({
  action,
  onChange,
  onRemove,
  members,
  teams,
  tags,
  attributeDefs,
}: {
  action: MacroAction
  onChange: (next: MacroAction) => void
  onRemove: () => void
  members: Choice[]
  teams: Choice[]
  tags: Choice[]
  attributeDefs: ConversationAttributeItem[]
}) {
  const intl = useIntl()
  return (
    <div className="flex items-center gap-2">
      <Select
        value={action.type}
        onValueChange={(v) => onChange(defaultAction(v as OfferedActionType))}
      >
        <SelectTrigger className="w-40 shrink-0">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {ACTION_TYPES.map((type) => (
            <SelectItem key={type} value={type}>
              {intl.formatMessage(ACTION_LABELS[type])}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>

      {action.type === 'assign_agent' && (
        <EntitySelect
          value={action.principalId}
          placeholder={intl.formatMessage({
            id: 'admin.settings.macros.editor.chooseAgent',
            defaultMessage: 'Choose agent',
          })}
          items={members}
          onChange={(v) => onChange({ type: 'assign_agent', principalId: v })}
        />
      )}

      {action.type === 'assign_team' && (
        <EntitySelect
          value={action.teamId}
          placeholder={intl.formatMessage({
            id: 'admin.settings.macros.editor.chooseTeam',
            defaultMessage: 'Choose team',
          })}
          items={teams}
          onChange={(v) => onChange({ type: 'assign_team', teamId: v })}
        />
      )}

      {action.type === 'add_tag' && (
        <EntitySelect
          value={action.tagId}
          placeholder={intl.formatMessage({
            id: 'admin.settings.macros.editor.chooseTag',
            defaultMessage: 'Choose tag',
          })}
          items={tags}
          onChange={(v) => onChange({ type: 'add_tag', tagId: v })}
        />
      )}

      {action.type === 'set_priority' && (
        <Select
          value={action.priority}
          onValueChange={(v) =>
            onChange({
              type: 'set_priority',
              priority: v as (typeof PRIORITIES)[number],
            })
          }
        >
          <SelectTrigger className="flex-1">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {PRIORITIES.map((p) => (
              <SelectItem key={p} value={p}>
                {intl.formatMessage(PRIORITY_LABELS[p])}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}

      {action.type === 'snooze' && (
        <Select
          value={action.preset}
          onValueChange={(v) =>
            onChange({
              type: 'snooze',
              preset: v as (typeof SNOOZE_PRESETS)[number],
            })
          }
        >
          <SelectTrigger className="flex-1">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {SNOOZE_PRESETS.map((p) => (
              <SelectItem key={p} value={p}>
                {intl.formatMessage(SNOOZE_LABELS[p])}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}

      {action.type === 'close' && <div className="flex-1" />}

      {action.type === 'set_attribute' && (
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <EntitySelect
            value={action.key}
            placeholder={intl.formatMessage({
              id: 'admin.settings.macros.editor.chooseAttribute',
              defaultMessage: 'Choose attribute',
            })}
            items={attributeDefs.map((d) => ({ id: d.key, name: d.label }))}
            onChange={(key) =>
              // Reset the value on a definition switch: types differ.
              onChange({ type: 'set_attribute', key, value: null })
            }
          />
          {(() => {
            const def = attributeDefs.find((d) => d.key === action.key)
            return def ? (
              <AttributeValueInput
                definition={def}
                value={action.value}
                onChange={(value) => onChange({ type: 'set_attribute', key: action.key, value })}
                className="min-w-0 flex-1"
              />
            ) : null
          })()}
        </div>
      )}

      <button
        type="button"
        onClick={onRemove}
        className="rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-destructive"
        aria-label={intl.formatMessage({
          id: 'admin.settings.macros.editor.removeAction',
          defaultMessage: 'Remove action',
        })}
      >
        <TrashIcon className="h-4 w-4" />
      </button>
    </div>
  )
}

/** The entity picker shared by the assign-agent / assign-team / add-tag actions. */
function EntitySelect({
  value,
  placeholder,
  items,
  onChange,
}: {
  value: string
  placeholder: string
  items: Array<{ id: string; name: string | null }>
  onChange: (id: string) => void
}) {
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger className="flex-1">
        <SelectValue placeholder={placeholder} />
      </SelectTrigger>
      <SelectContent>
        {items.map((it) => (
          <SelectItem key={it.id} value={it.id}>
            <span dir="auto">{it.name}</span>
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}
