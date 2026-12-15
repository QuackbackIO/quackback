import { useId, useState } from 'react'
import { defineMessage, useIntl } from 'react-intl'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { SettingRow } from '../setting-row'
import { PROVIDER_WORDS } from './provider-words'
import { fetchStatusRuleBoardsFn, saveLabelToPostFn } from '@/lib/server/functions/status-sync'
import { errorText } from '@/lib/client/error-text'

export const labelToPostSummary = defineMessage({
  id: 'admin.settings.integrations.label.summary',
  defaultMessage: 'Posts from label',
})

export function LabelToPost({
  integrationId,
  provider,
  config,
  enabled,
}: {
  integrationId: string
  provider: 'linear' | 'jira'
  config: Record<string, unknown>
  enabled: boolean
}) {
  const intl = useIntl()
  const id = useId()
  const client = useQueryClient()
  const rule = config.labelToPost as
    { enabled: boolean; label: string; boardId: string } | undefined
  const [on, setOn] = useState(rule?.enabled ?? false)
  const [label, setLabel] = useState(rule?.label ?? 'Quackback')
  const [boardId, setBoard] = useState(rule?.boardId ?? '')
  const boards = useQuery({
    queryKey: ['admin', 'status-rule-boards'],
    queryFn: () => fetchStatusRuleBoardsFn(),
    enabled: on,
  })
  const selectedBoard = boards.data?.find((board) => board.id === boardId)
  const save = useMutation({
    mutationFn: () =>
      saveLabelToPostFn({
        data: {
          integrationId,
          integrationType: provider,
          ...(on
            ? { enabled: true as const, label: label.trim(), boardId }
            : { enabled: false as const }),
        },
      }),
    onSuccess: () => client.invalidateQueries({ queryKey: ['admin', 'integrations'] }),
  })
  const disabled = !enabled || save.isPending
  const changed =
    on !== !!rule?.enabled || (on && (label.trim() !== rule?.label || boardId !== rule?.boardId))
  return (
    <div className="space-y-3 border-t pt-4">
      <SettingRow
        htmlFor={id}
        disabled={disabled}
        className="py-0"
        label={intl.formatMessage({
          id: 'admin.settings.integrations.label.title',
          defaultMessage: 'Create posts from labelled issues',
        })}
        control={<Switch id={id} checked={on} disabled={disabled} onCheckedChange={setOn} />}
      />
      {on && (
        <>
          <p className="text-xs text-muted-foreground">
            {intl.formatMessage(
              {
                id: 'admin.settings.integrations.label.hint',
                defaultMessage:
                  'Add this label to an issue in {app} to post its title and a short excerpt to the selected board.',
              },
              { app: provider === 'linear' ? 'Linear' : 'Jira' }
            )}
          </p>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="min-w-0 space-y-1">
              <Label htmlFor={id + '-label'}>
                {intl.formatMessage({
                  id: 'admin.settings.integrations.label.name',
                  defaultMessage: 'Label',
                })}
              </Label>
              <Input
                id={id + '-label'}
                value={label}
                disabled={disabled}
                maxLength={80}
                onChange={(e) => setLabel(e.target.value)}
              />
            </div>
            <div className="min-w-0 space-y-1">
              <Label htmlFor={id + '-board'}>
                {intl.formatMessage({
                  id: 'admin.settings.integrations.label.board',
                  defaultMessage: 'Post to',
                })}
              </Label>
              <Select
                value={selectedBoard?.id ?? ''}
                onValueChange={setBoard}
                disabled={disabled || boards.isPending}
              >
                <SelectTrigger id={id + '-board'} className="w-full">
                  <SelectValue
                    placeholder={intl.formatMessage(
                      boards.isPending ? PROVIDER_WORDS.loadingBoards : PROVIDER_WORDS.selectBoard
                    )}
                  >
                    {selectedBoard?.name}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {boards.data?.map((board) => (
                    <SelectItem key={board.id} value={board.id}>
                      {board.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
        </>
      )}
      {changed && (
        <Button
          size="sm"
          disabled={disabled || (on && (!label.trim() || !selectedBoard))}
          onClick={() => save.mutate()}
        >
          {intl.formatMessage(PROVIDER_WORDS.save)}
        </Button>
      )}
      {(save.isError || boards.isError) && (
        <p role="alert" className="text-sm text-destructive">
          {errorText(
            save.error ?? boards.error,
            intl.formatMessage({
              id: 'admin.settings.integrations.statusSyncConfig.saveFailed',
              defaultMessage: 'Failed to save changes',
            })
          )}
        </p>
      )}
    </div>
  )
}
