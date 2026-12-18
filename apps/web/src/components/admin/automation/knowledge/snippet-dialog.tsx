import { useEffect, useState, type ReactNode } from 'react'
import { useIntl } from 'react-intl'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { createSnippetFn, updateSnippetFn } from '@/lib/server/functions/assistant-snippets'
import type { AssistantSnippetWithAvailability } from '@/lib/server/domains/assistant/snippet.service'
import { canChangeAiItem } from '@/lib/shared/ai-permissions'
import type { AssistantAvailability } from '@/lib/shared/assistant/availability'
import { AgentCopilotSwitches } from '../agent-copilot-switches'
import { lockedSides, shownSnippetAvailability, type heldAiPermissions } from './knowledge-library'

/** The server's limits on a Q&A's question and answer. */
export const QUESTION_MAX = 120
export const ANSWER_MAX = 2000

/**
 * The one Q&A dialog: new, edit, or read-only for a Q&A on an assistant the
 * viewer does not manage. Training's Q&A list opens it, and so does the
 * inbox's Improve answer, which starts a new one from a `draft` and may name
 * its own `title` and a `footerStart` action.
 */
export function SnippetDialog({
  open,
  snippet,
  held,
  newAvailability,
  draft,
  title,
  footerStart,
  onOpenChange,
  onSaved,
}: {
  open: boolean
  snippet: AssistantSnippetWithAvailability | null
  held: ReturnType<typeof heldAiPermissions>
  newAvailability: AssistantAvailability
  /** What a new Q&A starts with; clipped to the server's limits. */
  draft?: { question: string; answer: string }
  title?: string
  footerStart?: ReactNode
  onOpenChange: (open: boolean) => void
  onSaved: () => Promise<void>
}) {
  const intl = useIntl()
  const [question, setQuestion] = useState('')
  const [answer, setAnswer] = useState('')
  const [availability, setAvailability] = useState<AssistantAvailability>(newAvailability)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState(false)

  useEffect(() => {
    if (!open) return
    setQuestion((snippet?.title ?? draft?.question ?? '').slice(0, QUESTION_MAX))
    setAnswer((snippet?.content ?? draft?.answer ?? '').slice(0, ANSWER_MAX))
    setAvailability(snippet ? shownSnippetAvailability(snippet) : newAvailability)
    setError(false)
    // newAvailability and draft are rebuilt every render; their values are what matter.
  }, [
    open,
    snippet,
    draft?.question,
    draft?.answer,
    newAvailability.agent,
    newAvailability.copilot,
  ])

  const stored = snippet?.availability ?? null
  const editable = snippet ? canChangeAiItem(held, snippet.availability, null) : true
  const locked = editable ? lockedSides(held, stored, availability) : { agent: true, copilot: true }
  const valid = question.trim().length > 0 && answer.trim().length > 0

  async function save() {
    if (!valid || !editable) return
    setSaving(true)
    setError(false)
    try {
      const text = { title: question.trim(), content: answer.trim() }
      if (snippet) {
        // Who uses it is sent only when the switches changed, so editing the
        // words of a legacy snippet leaves its stored audience as it is. One
        // turned off is saved on again, used by whoever the switches say.
        const shown = shownSnippetAvailability(snippet)
        const moved =
          !snippet.enabled ||
          availability.agent !== shown.agent ||
          availability.copilot !== shown.copilot
        await updateSnippetFn({
          data: {
            id: snippet.id,
            ...text,
            ...(moved ? { availability } : {}),
            ...(snippet.enabled ? {} : { enabled: true }),
          },
        })
      } else await createSnippetFn({ data: { ...text, availability } })
      await onSaved()
    } catch {
      setError(true)
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>
            {title ??
              (snippet
                ? intl.formatMessage({
                    id: 'automation.knowledge.snippets.editTitle',
                    defaultMessage: 'Edit Q&A',
                  })
                : intl.formatMessage({
                    id: 'automation.knowledge.snippets.new',
                    defaultMessage: 'New Q&A',
                  }))}
          </DialogTitle>
        </DialogHeader>
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault()
            void save()
          }}
        >
          <div className="space-y-1.5">
            <Label htmlFor="snippet-question">
              {intl.formatMessage({
                id: 'automation.knowledge.snippets.question',
                defaultMessage: 'Question',
              })}
            </Label>
            <Input
              id="snippet-question"
              value={question}
              maxLength={QUESTION_MAX}
              disabled={!editable}
              onChange={(e) => setQuestion(e.target.value)}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="snippet-answer">
              {intl.formatMessage({
                id: 'automation.knowledge.snippets.answer',
                defaultMessage: 'Answer',
              })}
            </Label>
            <Textarea
              id="snippet-answer"
              rows={5}
              value={answer}
              maxLength={ANSWER_MAX}
              disabled={!editable}
              onChange={(e) => setAnswer(e.target.value)}
              className="resize-none leading-relaxed"
            />
          </div>
          <div className="space-y-1.5">
            <p className="text-sm font-medium">
              {intl.formatMessage({
                id: 'automation.knowledge.library.usedBy',
                defaultMessage: 'Used by',
              })}
            </p>
            <AgentCopilotSwitches
              value={availability}
              onChange={setAvailability}
              disabled={locked}
            />
          </div>
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {intl.formatMessage({
                id: 'automation.knowledge.snippets.saveError',
                defaultMessage: 'The Q&A could not be saved.',
              })}
            </p>
          )}
          <DialogFooter className={footerStart ? 'sm:justify-between' : undefined}>
            {footerStart}
            <div className="flex flex-col-reverse gap-2 sm:flex-row">
              <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
                {intl.formatMessage({ id: 'automation.common.cancel', defaultMessage: 'Cancel' })}
              </Button>
              {editable && (
                <Button type="submit" disabled={!valid || saving}>
                  {intl.formatMessage({
                    id: 'automation.knowledge.library.save',
                    defaultMessage: 'Save',
                  })}
                </Button>
              )}
            </div>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
