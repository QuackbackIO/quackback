/**
 * The inbox's Improve answer: the Q&A dialog opened from an AI agent reply,
 * loaded only when a teammate uses the action. It starts a new Q&A from the
 * customer's question and the reply's words, or, when the reply cited a Q&A
 * the viewer may change, offers to update that one, with Create new instead.
 * Saving goes through the same server functions and checks as Training.
 */
import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { useIntl } from 'react-intl'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import type { ImproveAnswerSeed } from '@/components/conversation/improve-answer'
import { usePermission } from '@/lib/client/hooks/use-permission'
import {
  assistantKnowledgeKeys,
  assistantKnowledgeQueries,
} from '@/lib/client/queries/assistant-knowledge'
import { canChangeAiItem } from '@/lib/shared/ai-permissions'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { defaultAvailability, heldAiPermissions } from './knowledge-library'
import { SnippetDialog } from './snippet-dialog'

export default function ImproveAnswerDialog({
  seed,
  onClose,
}: {
  seed: ImproveAnswerSeed
  onClose: () => void
}) {
  const intl = useIntl()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const canAgent = usePermission(PERMISSIONS.AI_CUSTOMER_MANAGE)
  const canCopilot = usePermission(PERMISSIONS.AI_TEAMMATE_MANAGE)
  const held = heldAiPermissions(canAgent, canCopilot)
  const [createNew, setCreateNew] = useState(false)
  const snippets = useQuery({
    ...assistantKnowledgeQueries.snippets(),
    enabled: seed.snippetId !== null,
  })

  // Wait for the cited Q&A before opening, so the dialog does not change under the teammate.
  if (seed.snippetId !== null && snippets.isPending) return null
  const cited = snippets.data?.find((s) => s.id === seed.snippetId) ?? null
  const update =
    cited && !createNew && canChangeAiItem(held, cited.availability, null) ? cited : null

  async function saved() {
    onClose()
    await queryClient.invalidateQueries({ queryKey: assistantKnowledgeKeys.snippets() })
    toast.success(
      intl.formatMessage({
        id: 'automation.knowledge.improveAnswer.saved',
        defaultMessage: 'Q&A saved',
      }),
      {
        action: {
          label: intl.formatMessage({
            id: 'automation.knowledge.improveAnswer.view',
            defaultMessage: 'View',
          }),
          onClick: () => void navigate({ to: '/admin/settings/ai/training', hash: 'qa' }),
        },
      }
    )
  }

  return (
    <SnippetDialog
      key={update ? 'update' : 'create'}
      open
      snippet={update}
      held={held}
      newAvailability={defaultAvailability(canAgent, canCopilot)}
      draft={{ question: seed.question, answer: seed.answer }}
      title={
        update
          ? intl.formatMessage({
              id: 'automation.knowledge.improveAnswer.updateTitle',
              defaultMessage: 'Update Q&A',
            })
          : intl.formatMessage({
              id: 'automation.knowledge.improveAnswer.action',
              defaultMessage: 'Improve answer',
            })
      }
      footerStart={
        update ? (
          <Button type="button" variant="ghost" onClick={() => setCreateNew(true)}>
            {intl.formatMessage({
              id: 'automation.knowledge.improveAnswer.createInstead',
              defaultMessage: 'Create new instead',
            })}
          </Button>
        ) : undefined
      }
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
      onSaved={saved}
    />
  )
}
