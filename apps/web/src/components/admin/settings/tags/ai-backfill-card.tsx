/**
 * One-action AI tag backfill on the tags settings page: an admin picks a
 * board and applies every tag carrying an AI prompt to that board's existing
 * untagged posts. The server batches the work, so a "more remain" result
 * invites a repeat click rather than failing. Hidden when no tag carries an
 * AI prompt, so there is nothing to apply.
 */
import { useIntl } from 'react-intl'
import { useState } from 'react'
import { toast } from 'sonner'
import { SparklesIcon } from '@heroicons/react/24/solid'
import { Button } from '@/components/ui/button'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { SettingsCard } from '@/components/admin/settings/settings-card'
import { backfillAiTagsFn } from '@/lib/server/functions/post-tags'
import type { Board, PostTag } from '@/lib/shared/db-types'
import { toastError } from '@/lib/client/error-notice'

interface AiBackfillCardProps {
  tags: PostTag[]
  boards: Board[]
}

export function AiBackfillCard({ tags, boards }: AiBackfillCardProps) {
  const intl = useIntl()
  const [boardId, setBoardId] = useState('')
  const [isRunning, setIsRunning] = useState(false)

  const promptedCount = tags.filter((t) => t.aiPrompt?.trim()).length
  if (promptedCount === 0) return null

  async function handleRun() {
    if (!boardId) return
    setIsRunning(true)
    try {
      const result = await backfillAiTagsFn({ data: { boardId } })
      if (result.scanned === 0) {
        toast.info(
          intl.formatMessage({
            id: 'admin.settings.channels.aiBackfill.none',
            defaultMessage: 'No untagged posts on this board',
          })
        )
      } else {
        toast.success(
          intl.formatMessage(
            {
              id: 'admin.settings.channels.aiBackfill.tagged',
              defaultMessage:
                'Tagged {tagged, number} of {scanned, plural, one {# untagged post} other {# untagged posts}}{more, select, yes { (more remain, run again to continue)} other {}}',
            },
            { tagged: result.tagged, scanned: result.scanned, more: result.hasMore ? 'yes' : 'no' }
          )
        )
      }
    } catch (err) {
      toastError(
        err,
        intl.formatMessage({
          id: 'admin.settings.channels.aiBackfill.failed',
          defaultMessage: 'Failed to apply AI tags',
        })
      )
    } finally {
      setIsRunning(false)
    }
  }

  return (
    <SettingsCard
      title={intl.formatMessage({
        id: 'admin.settings.channels.aiBackfill.title',
        defaultMessage: 'AI auto-tagging',
      })}
      description={intl.formatMessage(
        {
          id: 'admin.settings.channels.aiBackfill.description',
          defaultMessage:
            '{count, plural, one {# tag has} other {# tags have}} an AI rule. New posts are tagged automatically; apply the same rules to existing untagged posts.',
        },
        { count: promptedCount }
      )}
      contentClassName="p-4"
    >
      <div className="flex items-center gap-2">
        <Select value={boardId} onValueChange={setBoardId}>
          <SelectTrigger
            size="sm"
            className="w-56"
            aria-label={intl.formatMessage({
              id: 'admin.settings.channels.aiBackfill.board',
              defaultMessage: 'Board',
            })}
          >
            <SelectValue
              placeholder={intl.formatMessage({
                id: 'admin.settings.channels.aiBackfill.chooseBoard',
                defaultMessage: 'Choose a board',
              })}
            />
          </SelectTrigger>
          <SelectContent>
            {boards.map((board) => (
              <SelectItem key={board.id} value={board.id}>
                {board.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Button size="sm" onClick={handleRun} disabled={!boardId || isRunning}>
          <SparklesIcon className="h-3.5 w-3.5" />
          {isRunning
            ? intl.formatMessage({
                id: 'admin.settings.channels.aiBackfill.applying',
                defaultMessage: 'Applying…',
              })
            : intl.formatMessage({
                id: 'admin.settings.channels.aiBackfill.apply',
                defaultMessage: 'Apply to untagged posts',
              })}
        </Button>
      </div>
    </SettingsCard>
  )
}
