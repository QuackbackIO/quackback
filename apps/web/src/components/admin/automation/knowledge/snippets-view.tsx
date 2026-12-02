import { useEffect, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useIntl } from 'react-intl'
import { toast } from 'sonner'
import { ChatBubbleBottomCenterTextIcon } from '@heroicons/react/24/outline'
import { SettingsCard } from '@/components/admin/settings/settings-card'
import { ConfirmDialog } from '@/components/shared/confirm-dialog'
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
import { usePermission } from '@/lib/client/hooks/use-permission'
import {
  assistantKnowledgeKeys,
  assistantKnowledgeQueries,
} from '@/lib/client/queries/assistant-knowledge'
import {
  createSnippetFn,
  deleteSnippetFn,
  updateSnippetFn,
} from '@/lib/server/functions/assistant-snippets'
import type { AssistantSnippetWithAvailability } from '@/lib/server/domains/assistant/snippet.service'
import { canChangeAiItem } from '@/lib/shared/ai-permissions'
import type { AssistantAvailability } from '@/lib/shared/assistant/availability'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { AgentCopilotSwitches } from '../agent-copilot-switches'
import {
  defaultAvailability,
  heldAiPermissions,
  lockedSides,
  matchesQuery,
} from './knowledge-library'
import {
  AvailabilityBadge,
  KnowledgeRow,
  LibrarySearch,
  RowMenu,
  type RowMenuItem,
  useHeaderPress,
} from './knowledge-row'

const QUESTION_MAX = 120
const ANSWER_MAX = 2000

/**
 * Snippets: short question-and-answer pairs Quackback AI answers from. New
 * snippet (the header button) and a row both open one dialog; a snippet on an
 * assistant the viewer does not manage opens read-only.
 */
export function SnippetsView({
  createRequest,
  onReady,
}: {
  createRequest: number
  onReady?: () => void
}) {
  const intl = useIntl()
  const queryClient = useQueryClient()
  const canAgent = usePermission(PERMISSIONS.AI_CUSTOMER_MANAGE)
  const canCopilot = usePermission(PERMISSIONS.AI_TEAMMATE_MANAGE)
  const held = heldAiPermissions(canAgent, canCopilot)
  const snippetsQuery = useQuery(assistantKnowledgeQueries.snippets())
  const [query, setQuery] = useState('')
  const [dialog, setDialog] = useState<{ snippet: AssistantSnippetWithAvailability | null } | null>(
    null
  )
  const [deleting, setDeleting] = useState<AssistantSnippetWithAvailability | null>(null)

  useHeaderPress(createRequest, () => setDialog({ snippet: null }), onReady)

  const refresh = () =>
    queryClient.invalidateQueries({ queryKey: assistantKnowledgeKeys.snippets() })
  const canEdit = (snippet: AssistantSnippetWithAvailability) =>
    canChangeAiItem(held, snippet.availability, null)

  async function confirmDelete() {
    if (!deleting) return
    try {
      await deleteSnippetFn({ data: { id: deleting.id } })
      setDeleting(null)
      await refresh()
    } catch {
      toast.error(
        intl.formatMessage({
          id: 'automation.knowledge.library.deleteError',
          defaultMessage: 'This could not be deleted.',
        })
      )
    }
  }

  const snippets = snippetsQuery.data ?? []
  const shown = snippets.filter((s) => matchesQuery(query, s.title, s.content))

  let body
  if (snippetsQuery.isError) {
    body = (
      <SettingsCard>
        <div className="flex flex-col items-start gap-3">
          <p role="alert" className="text-sm text-destructive">
            {intl.formatMessage({
              id: 'automation.knowledge.library.loadError',
              defaultMessage: 'This list could not be loaded.',
            })}
          </p>
          <Button variant="outline" size="sm" onClick={() => void snippetsQuery.refetch()}>
            {intl.formatMessage({ id: 'automation.agent.retry', defaultMessage: 'Try again' })}
          </Button>
        </div>
      </SettingsCard>
    )
  } else if (snippetsQuery.isPending) {
    body = (
      <SettingsCard>
        <p role="status" className="text-sm text-muted-foreground">
          {intl.formatMessage({
            id: 'automation.knowledge.library.loading',
            defaultMessage: 'Loading…',
          })}
        </p>
      </SettingsCard>
    )
  } else if (snippets.length === 0) {
    body = (
      <SettingsCard>
        <div
          data-testid="snippets-empty"
          className="flex flex-col items-center justify-center rounded-xl border-[1.5px] border-dashed border-border px-4 py-11 text-center"
        >
          <h3 className="text-[15px] font-semibold">
            {intl.formatMessage({
              id: 'automation.knowledge.snippets.emptyTitle',
              defaultMessage: 'No snippets yet',
            })}
          </h3>
          <Button
            variant="outline"
            size="sm"
            className="mt-4"
            onClick={() => setDialog({ snippet: null })}
          >
            {intl.formatMessage({
              id: 'automation.knowledge.snippets.new',
              defaultMessage: 'New snippet',
            })}
          </Button>
        </div>
      </SettingsCard>
    )
  } else {
    body = (
      <SettingsCard flush>
        <LibrarySearch
          value={query}
          onChange={setQuery}
          placeholder={intl.formatMessage({
            id: 'automation.knowledge.snippets.search',
            defaultMessage: 'Search snippets',
          })}
        />
        {shown.length === 0 ? (
          <p className="px-4 py-5 text-center text-sm text-muted-foreground sm:px-6">
            {intl.formatMessage(
              {
                id: 'automation.knowledge.library.noResults',
                defaultMessage: 'Nothing matches "{query}".',
              },
              { query: query.trim() }
            )}
          </p>
        ) : (
          <div className="divide-y divide-border/50">
            {shown.map((snippet) => {
              const editable = canEdit(snippet)
              const items: RowMenuItem[] = [
                {
                  label: intl.formatMessage({
                    id: 'automation.agent.guidance.edit',
                    defaultMessage: 'Edit',
                  }),
                  onSelect: () => setDialog({ snippet }),
                },
                ...(editable
                  ? [
                      {
                        label: intl.formatMessage({
                          id: 'automation.agent.guidance.delete',
                          defaultMessage: 'Delete',
                        }),
                        onSelect: () => setDeleting(snippet),
                        destructive: true,
                      },
                    ]
                  : []),
              ]
              return (
                <KnowledgeRow
                  key={snippet.id}
                  icon={ChatBubbleBottomCenterTextIcon}
                  title={snippet.title}
                  onOpen={() => setDialog({ snippet })}
                  trailing={<AvailabilityBadge availability={snippet.availability} />}
                  menu={<RowMenu label={snippet.title} items={items} />}
                />
              )
            })}
          </div>
        )}
      </SettingsCard>
    )
  }

  return (
    <div data-testid="snippets-view">
      {body}
      <SnippetDialog
        open={dialog !== null}
        snippet={dialog?.snippet ?? null}
        held={held}
        newAvailability={defaultAvailability(canAgent, canCopilot)}
        onOpenChange={(open) => {
          if (!open) setDialog(null)
        }}
        onSaved={async () => {
          setDialog(null)
          await refresh()
        }}
      />
      <ConfirmDialog
        open={Boolean(deleting)}
        onOpenChange={(open) => {
          if (!open) setDeleting(null)
        }}
        title={intl.formatMessage({
          id: 'automation.knowledge.snippets.deleteTitle',
          defaultMessage: 'Delete snippet?',
        })}
        description={intl.formatMessage(
          {
            id: 'automation.knowledge.documents.deleteDescription',
            defaultMessage: '"{name}" will no longer be used. This cannot be undone.',
          },
          { name: deleting?.title ?? '' }
        )}
        confirmLabel={intl.formatMessage({
          id: 'automation.agent.guidance.delete',
          defaultMessage: 'Delete',
        })}
        cancelLabel={intl.formatMessage({
          id: 'automation.common.cancel',
          defaultMessage: 'Cancel',
        })}
        variant="destructive"
        onConfirm={confirmDelete}
      />
    </div>
  )
}

function SnippetDialog({
  open,
  snippet,
  held,
  newAvailability,
  onOpenChange,
  onSaved,
}: {
  open: boolean
  snippet: AssistantSnippetWithAvailability | null
  held: ReturnType<typeof heldAiPermissions>
  newAvailability: AssistantAvailability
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
    setQuestion(snippet?.title ?? '')
    setAnswer(snippet?.content ?? '')
    setAvailability(snippet?.availability ?? newAvailability)
    setError(false)
    // newAvailability is rebuilt every render; the permissions behind it are what matter.
  }, [open, snippet, newAvailability.agent, newAvailability.copilot])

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
        // words of a legacy snippet leaves its stored audience as it is.
        const moved =
          availability.agent !== snippet.availability.agent ||
          availability.copilot !== snippet.availability.copilot
        await updateSnippetFn({
          data: { id: snippet.id, ...text, ...(moved ? { availability } : {}) },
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
            {snippet
              ? intl.formatMessage({
                  id: 'automation.knowledge.snippets.editTitle',
                  defaultMessage: 'Edit snippet',
                })
              : intl.formatMessage({
                  id: 'automation.knowledge.snippets.new',
                  defaultMessage: 'New snippet',
                })}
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
                defaultMessage: 'The snippet could not be saved.',
              })}
            </p>
          )}
          <DialogFooter>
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
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
