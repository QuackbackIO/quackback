import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useIntl } from 'react-intl'
import { toast } from 'sonner'
import { ChatBubbleBottomCenterTextIcon } from '@heroicons/react/24/outline'
import { SettingsCard } from '@/components/admin/settings/settings-card'
import { ConfirmDialog } from '@/components/shared/confirm-dialog'
import { NewButton } from '@/components/shared/new-button'
import { Button } from '@/components/ui/button'
import { usePermission } from '@/lib/client/hooks/use-permission'
import {
  assistantKnowledgeKeys,
  assistantKnowledgeQueries,
} from '@/lib/client/queries/assistant-knowledge'
import { deleteSnippetFn } from '@/lib/server/functions/assistant-snippets'
import type { AssistantSnippetWithAvailability } from '@/lib/server/domains/assistant/snippet.service'
import { canChangeAiItem } from '@/lib/shared/ai-permissions'
import { PERMISSIONS } from '@/lib/shared/permissions'
import type { TrainingSectionHead } from '../training-sections'
import {
  defaultAvailability,
  heldAiPermissions,
  matchesQuery,
  shownSnippetAvailability,
} from './knowledge-library'
import {
  AvailabilityBadge,
  KnowledgeRow,
  LibrarySearch,
  RowMenu,
  type RowMenuItem,
} from './knowledge-row'
import { SnippetDialog } from './snippet-dialog'

/**
 * Training's Q&A section (stored as snippets): short question-and-answer
 * pairs Quackback AI answers from. New Q&A (the section's button) and a row
 * both open one dialog; one on an assistant the viewer does not manage opens
 * read-only.
 */
export function SnippetsView({ head: sectionHead }: { head: TrainingSectionHead }) {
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

  const head = {
    ...sectionHead,
    action: (
      <NewButton noun="Q&A" onClick={() => setDialog({ snippet: null })}>
        {intl.formatMessage({
          id: 'automation.knowledge.snippets.new',
          defaultMessage: 'New Q&A',
        })}
      </NewButton>
    ),
  }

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
      <SettingsCard {...head}>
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
      <SettingsCard {...head}>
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
      <SettingsCard {...head}>
        <div
          data-testid="snippets-empty"
          className="flex flex-col items-center justify-center rounded-xl border-[1.5px] border-dashed border-border px-4 py-11 text-center"
        >
          <h3 className="text-[15px] font-semibold">
            {intl.formatMessage({
              id: 'automation.knowledge.snippets.emptyTitle',
              defaultMessage: 'No Q&A yet',
            })}
          </h3>
        </div>
      </SettingsCard>
    )
  } else {
    body = (
      <SettingsCard {...head} flush>
        <LibrarySearch
          value={query}
          onChange={setQuery}
          placeholder={intl.formatMessage({
            id: 'automation.knowledge.snippets.search',
            defaultMessage: 'Search Q&A',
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
                  trailing={<AvailabilityBadge availability={shownSnippetAvailability(snippet)} />}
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
          defaultMessage: 'Delete Q&A?',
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
