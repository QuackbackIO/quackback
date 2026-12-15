import { useId } from 'react'
import { FormattedMessage, useIntl } from 'react-intl'
import { useSuspenseQuery } from '@tanstack/react-query'
import {
  ArrowsRightLeftIcon,
  ArrowRightIcon,
  ArrowLeftIcon,
  PlusIcon,
  XMarkIcon,
} from '@heroicons/react/24/outline'
import { Button } from '@/components/ui/button'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { adminQueries } from '@/lib/client/queries/admin'
import { fetchStatusRuleBoardsFn } from '@/lib/server/functions/status-sync'
import type { StatusRule } from '@/lib/shared/status-rules'
import { SettingRow } from '../setting-row'
import { Switch } from '@/components/ui/switch'
import { cn } from '@/lib/shared/utils'

type Choice = { id: string; name: string }
interface RuleEditorProps {
  rules: StatusRule[]
  reviewInbound: boolean
  name: string
  externalStatuses: Choice[]
  dirty: boolean
  disabled: boolean
  refusal: { ruleId: string | null; message: string } | null
  onEdit: (rules: StatusRule[] | null) => void
  onSave: () => void
}

const ANY_BOARD = '__all__'
const nextDirection: Record<StatusRule['direction'], StatusRule['direction']> = {
  both: 'to_remote',
  to_remote: 'from_remote',
  from_remote: 'both',
}

const directionIcons = {
  both: <ArrowsRightLeftIcon className="size-4 rtl:-scale-x-100" aria-hidden="true" />,
  to_remote: <ArrowRightIcon className="size-4 rtl:-scale-x-100" aria-hidden="true" />,
  from_remote: <ArrowLeftIcon className="size-4 rtl:-scale-x-100" aria-hidden="true" />,
}

const columns = '@xl:grid-cols-[minmax(0,1fr)_2rem_minmax(0,1fr)_minmax(0,1fr)_6rem_2rem]'

export function StatusRuleEditor({
  rules,
  reviewInbound,
  name,
  externalStatuses,
  dirty,
  disabled,
  refusal,
  onEdit,
  onSave,
}: RuleEditorProps) {
  const intl = useIntl()
  const editorId = useId()
  const { data: statuses } = useSuspenseQuery(adminQueries.statuses())
  const { data: boards } = useSuspenseQuery({
    queryKey: ['admin', 'status-rule-boards'],
    queryFn: () => fetchStatusRuleBoardsFn(),
  })
  // A provider can list a state once per team, but the inbound protocol
  // identifies a state only by its canonical name (the option's id).
  const states = [...new Map(externalStatuses.map((s) => [s.id, s])).values()]
  const postLabel = intl.formatMessage({
    id: 'admin.settings.integrations.statusRules.post',
    defaultMessage: 'Post status',
  })
  const trackerLabel = intl.formatMessage(
    { id: 'admin.settings.integrations.statusRules.external', defaultMessage: '{name} status' },
    { name }
  )
  const boardLabel = intl.formatMessage({
    id: 'admin.settings.integrations.statusRules.board',
    defaultMessage: 'Board',
  })
  const anyBoard = intl.formatMessage({
    id: 'admin.settings.integrations.statusRules.any',
    defaultMessage: 'Any board',
  })
  const notifyLabel = intl.formatMessage({
    id: 'admin.settings.integrations.statusRules.notify',
    defaultMessage: 'Notify voters',
  })
  const remove = intl.formatMessage({
    id: 'admin.settings.integrations.statusRules.remove',
    defaultMessage: 'Remove rule',
  })
  const directions = {
    both: intl.formatMessage({
      id: 'admin.settings.integrations.statusRules.both',
      defaultMessage: 'Both ways',
    }),
    to_remote: intl.formatMessage(
      { id: 'admin.settings.integrations.statusRules.out', defaultMessage: 'Posts to {name} only' },
      { name }
    ),
    from_remote: intl.formatMessage(
      { id: 'admin.settings.integrations.statusRules.in', defaultMessage: '{name} to posts only' },
      { name }
    ),
  }
  const add = () => {
    const state =
      states.find(
        (item) =>
          !rules.some(
            (rule) =>
              rule.boardId === null &&
              rule.direction !== 'to_remote' &&
              rule.externalStatus === item.id
          )
      ) ?? states[0]
    if (!state || !statuses.length) return
    onEdit([
      ...rules,
      {
        id: crypto.randomUUID(),
        postStatusId: statuses[0].id,
        externalStatus: state.id,
        direction: reviewInbound ? 'to_remote' : 'both',
        boardId: null,
        notify: false,
      },
    ])
  }
  return (
    <div className="@container space-y-3">
      <p className="text-xs text-muted-foreground">
        <FormattedMessage
          id="admin.settings.integrations.statusRules.hint"
          defaultMessage="Review changes to {name} in Sync history. They are never sent automatically."
          values={{ name }}
        />
      </p>
      {rules.length > 0 && (
        <div className="space-y-2">
          <div
            aria-hidden="true"
            className={cn(
              'hidden items-center gap-2 [overflow-wrap:anywhere] text-xs text-muted-foreground @xl:grid',
              columns
            )}
          >
            <span>{postLabel}</span>
            <span />
            <span>{trackerLabel}</span>
            <span>{boardLabel}</span>
            <span className="text-center">{notifyLabel}</span>
          </div>
          {rules.map((rule, index) => {
            const update = (patch: Partial<StatusRule>) =>
              onEdit(rules.map((row) => (row.id === rule.id ? { ...row, ...patch } : row)))
            const direction = directions[rule.direction]
            const notifyId = `${editorId}-notify-${index}`
            const notifyDisabled = disabled || reviewInbound || rule.direction === 'to_remote'
            return (
              <div
                key={rule.id}
                role="group"
                aria-label={intl.formatNumber(index + 1)}
                className="space-y-1.5 rounded-panel border p-2.5 @xl:rounded-none @xl:border-0 @xl:p-0"
              >
                <div className={cn('grid items-center gap-2', columns)}>
                  <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_2rem_minmax(0,1fr)] items-center gap-1 @xl:contents">
                    <RuleSelect
                      label={postLabel}
                      choices={statuses}
                      value={rule.postStatusId}
                      onChange={(postStatusId) => update({ postStatusId })}
                      disabled={disabled}
                    />
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      type="button"
                      aria-label={direction}
                      title={direction}
                      disabled={disabled || reviewInbound}
                      onClick={() => update({ direction: nextDirection[rule.direction] })}
                    >
                      {directionIcons[rule.direction]}
                    </Button>
                    <RuleSelect
                      label={trackerLabel}
                      choices={states}
                      value={rule.externalStatus}
                      onChange={(externalStatus) => update({ externalStatus })}
                      disabled={disabled}
                      fallback={rule.externalStatus}
                    />
                  </div>
                  <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto_2rem] items-center gap-2 @xl:contents">
                    <RuleSelect
                      label={boardLabel}
                      choices={[{ id: ANY_BOARD, name: anyBoard }, ...boards]}
                      value={rule.boardId ?? ANY_BOARD}
                      onChange={(boardId) =>
                        update({ boardId: boardId === ANY_BOARD ? null : boardId })
                      }
                      disabled={disabled}
                    />
                    <SettingRow
                      htmlFor={notifyId}
                      className="justify-center gap-1.5 py-0 @xl:[&>div:first-child]:sr-only"
                      disabled={notifyDisabled}
                      label={
                        <span className="max-w-24 [overflow-wrap:anywhere] text-xs font-normal leading-tight text-muted-foreground">
                          {notifyLabel}
                        </span>
                      }
                      control={
                        <Switch
                          id={notifyId}
                          title={notifyLabel}
                          checked={!reviewInbound && rule.direction !== 'to_remote' && rule.notify}
                          disabled={notifyDisabled}
                          onCheckedChange={(notify) => update({ notify })}
                        />
                      }
                    />
                    <Button
                      variant="ghost"
                      type="button"
                      disabled={disabled}
                      size="icon-sm"
                      title={remove}
                      aria-label={remove}
                      onClick={() => onEdit(rules.filter((row) => row.id !== rule.id))}
                    >
                      <XMarkIcon aria-hidden="true" className="size-4" />
                    </Button>
                  </div>
                </div>
                {refusal?.ruleId === rule.id && (
                  <p role="alert" className="break-words text-xs text-destructive">
                    {refusal.message}
                  </p>
                )}
              </div>
            )
          })}
        </div>
      )}
      {refusal && !refusal.ruleId && (
        <p role="alert" className="text-xs text-destructive">
          {refusal.message}
        </p>
      )}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Button
          variant="outline"
          size="sm"
          type="button"
          disabled={disabled || !statuses.length || !states.length || rules.length >= 500}
          onClick={add}
        >
          <PlusIcon aria-hidden="true" className="size-4" />
          <FormattedMessage
            id="admin.settings.integrations.statusRules.add"
            defaultMessage="Add rule"
          />
        </Button>
        {dirty && (
          <div className="flex gap-2">
            <Button
              variant="ghost"
              type="button"
              size="sm"
              disabled={disabled}
              onClick={() => onEdit(null)}
            >
              <FormattedMessage id="common.cancel" defaultMessage="Cancel" />
            </Button>
            <Button type="button" size="sm" disabled={disabled} onClick={onSave}>
              <FormattedMessage id="admin.shell.authorSelector.save" defaultMessage="Save" />
            </Button>
          </div>
        )}
      </div>
    </div>
  )
}

function RuleSelect({
  label,
  choices,
  value,
  onChange,
  disabled,
  fallback,
}: {
  label: string
  choices: Choice[]
  value: string
  onChange: (id: string) => void
  disabled: boolean
  fallback?: string
}) {
  const selected = choices.find((c) => c.id === value)?.name
  return (
    <Select disabled={disabled} value={value} onValueChange={onChange}>
      <SelectTrigger
        size="sm"
        aria-label={label}
        className="min-w-0 w-full px-2"
        title={selected ?? fallback}
      >
        <SelectValue className="min-w-0">
          <span className="truncate">{selected ?? fallback ?? label}</span>
        </SelectValue>
      </SelectTrigger>
      <SelectContent>
        {choices.map((choice) => (
          <SelectItem key={choice.id} value={choice.id}>
            {choice.name}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}
