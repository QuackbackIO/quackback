import { useEffect, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useIntl, type MessageDescriptor } from 'react-intl'
import { SettingsCard } from '@/components/admin/settings/settings-card'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { usePermission } from '@/lib/client/hooks/use-permission'
import { assistantQueries } from '@/lib/client/queries/assistant'
import {
  useUpdateAssistantAgentKnowledge,
  useUpdateAssistantCopilotKnowledge,
} from '@/lib/client/mutations/assistant'
import {
  ASSISTANT_AGENT_KNOWLEDGE_SOURCES,
  ASSISTANT_COPILOT_KNOWLEDGE_SOURCES,
} from '@/lib/shared/assistant/config'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { isAssistantFieldManaged, useUnsavedChanges } from './assistant-form'
import { useAssistantSave } from './assistant-save-queue'
import { useTrainingSectionHead } from './training-sections'

/**
 * Every knowledge source's admin label, help text, and readiness live in one
 * map (C2-style single vocabulary site). `readiness` distinguishes how a source
 * grounds: 'ready' sources are retrieval-indexed and carry no badge; 'live' is
 * the status source, a real-time `get_status` lookup rather than an index, and
 * is the one source that says so. Feedback posts say which boards each
 * assistant reads, because the Agent only ever sees public boards (D8), cited
 * as customer feedback.
 */
const SOURCE_META = {
  helpCenter: {
    label: { id: 'automation.knowledge.source.helpCenter.label', defaultMessage: 'Help center' },
    description: {
      id: 'automation.knowledge.source.helpCenter.description',
      defaultMessage: 'Published help center articles.',
    },
    readiness: 'ready',
  },
  posts: {
    label: { id: 'automation.knowledge.source.posts.label', defaultMessage: 'Feedback posts' },
    description: {
      id: 'automation.knowledge.source.posts.bothDescription',
      defaultMessage: 'Public boards for the Agent; all boards for Copilot.',
    },
    readiness: 'ready',
  },
  pastConversations: {
    label: {
      id: 'automation.knowledge.source.pastConversations.label',
      defaultMessage: 'Past conversations',
    },
    description: {
      id: 'automation.knowledge.source.pastConversations.description',
      defaultMessage: 'Earlier conversations with the same customer.',
    },
    readiness: 'ready',
  },
  internalNotes: {
    label: {
      id: 'automation.knowledge.source.internalNotes.label',
      defaultMessage: 'Internal notes',
    },
    description: {
      id: 'automation.knowledge.source.internalNotes.description',
      defaultMessage: 'Private teammate notes on the conversation. Never used in drafts.',
    },
    readiness: 'ready',
  },
  tickets: {
    label: { id: 'automation.knowledge.source.tickets.label', defaultMessage: 'Tickets' },
    description: {
      id: 'automation.knowledge.source.tickets.description',
      defaultMessage: 'Resolution summaries from closed tickets.',
    },
    readiness: 'ready',
  },
  changelog: {
    label: { id: 'automation.knowledge.source.changelog.label', defaultMessage: 'Changelog' },
    description: {
      id: 'automation.knowledge.source.changelog.description',
      defaultMessage: 'Published changelog entries.',
    },
    readiness: 'ready',
  },
  documents: {
    label: { id: 'automation.knowledge.source.documents.label', defaultMessage: 'Documents' },
    description: {
      id: 'automation.knowledge.source.documents.description',
      defaultMessage: 'Files you upload. Each can be limited to one assistant.',
    },
    readiness: 'ready',
  },
  status: {
    label: { id: 'automation.knowledge.source.status.label', defaultMessage: 'System status' },
    description: {
      id: 'automation.knowledge.source.status.description',
      defaultMessage: 'Live status components, incidents, and maintenance windows.',
    },
    readiness: 'live',
  },
} as const satisfies Record<
  string,
  {
    label: MessageDescriptor
    description: MessageDescriptor
    readiness: 'ready' | 'live'
  }
>

/**
 * The rows of the Sources grid, in order: the sources both assistants read,
 * then the team-only ones, which the customer-facing Agent never reads.
 */
export const KNOWLEDGE_SOURCE_ORDER = [
  'helpCenter',
  'posts',
  'changelog',
  'documents',
  'status',
  'pastConversations',
  'internalNotes',
  'tickets',
] as const satisfies readonly (keyof typeof SOURCE_META)[]

type KnowledgeColumnKind = 'agent' | 'copilot'

const COLUMN_SOURCES: Record<KnowledgeColumnKind, readonly string[]> = {
  agent: ASSISTANT_AGENT_KNOWLEDGE_SOURCES,
  copilot: ASSISTANT_COPILOT_KNOWLEDGE_SOURCES,
}

function LiveLookupBadge() {
  const intl = useIntl()
  return (
    <Badge size="sm" variant="outline">
      {intl.formatMessage({
        id: 'automation.knowledge.readiness.live',
        defaultMessage: 'Live lookup',
      })}
    </Badge>
  )
}

function KnowledgeLoading() {
  const intl = useIntl()
  const head = useTrainingSectionHead('sources')
  return (
    <SettingsCard {...head}>
      <p role="status" className="text-sm text-muted-foreground">
        {intl.formatMessage({
          id: 'automation.agent.loading',
          defaultMessage: 'Loading AI agent settings…',
        })}
      </p>
    </SettingsCard>
  )
}

function KnowledgeError({ onRetry }: { onRetry: () => void }) {
  const intl = useIntl()
  const head = useTrainingSectionHead('sources')
  return (
    <SettingsCard {...head}>
      <div className="flex flex-col items-start gap-3">
        <p role="alert" className="text-sm text-destructive">
          {intl.formatMessage({
            id: 'automation.agent.loadError',
            defaultMessage: 'AI agent settings could not be loaded.',
          })}
        </p>
        <Button variant="outline" size="sm" onClick={onRetry}>
          {intl.formatMessage({ id: 'automation.agent.retry', defaultMessage: 'Try again' })}
        </Button>
      </div>
    </SettingsCard>
  )
}

interface KnowledgeColumn {
  /** The column's sources as shown, null until the settings load. */
  knowledge: Readonly<Record<string, boolean>> | null
  busy: boolean
  isManaged: (source: string) => boolean
  toggle: (source: string, next: boolean) => Promise<void>
}

/**
 * One assistant's column: its knowledge as shown, saved through its own server
 * function (the Agent's under ai.customer.manage, Copilot's under
 * ai.teammate.manage). A toggle shows at once and is saved on the latest saved
 * settings; after a failed save the column shows what is actually saved.
 */
function useKnowledgeColumn(kind: KnowledgeColumnKind): KnowledgeColumn {
  const settingsQuery = useQuery(assistantQueries.settings())
  const queryClient = useQueryClient()
  const saveQueued = useAssistantSave()
  const updateAgent = useUpdateAssistantAgentKnowledge()
  const updateCopilot = useUpdateAssistantCopilotKnowledge()
  const update = kind === 'agent' ? updateAgent : updateCopilot
  const [pending, setPending] = useState(0)
  useUnsavedChanges(pending > 0, 'knowledge')
  const [knowledge, setKnowledge] = useState<Readonly<Record<string, boolean>> | null>(null)

  useEffect(() => {
    if (settingsQuery.data && pending === 0) {
      setKnowledge(settingsQuery.data.config.agents[kind].knowledge)
    }
  }, [settingsQuery.data, pending, kind])

  const managedPaths = settingsQuery.data?.managedFieldPaths ?? []

  async function toggle(source: string, next: boolean) {
    setKnowledge((current) => current && { ...current, [source]: next })
    setPending((count) => count + 1)
    try {
      // Built on the latest saved knowledge, so toggles and other saves made
      // before this one runs are kept. The server re-validates every field.
      await saveQueued((latest) =>
        kind === 'agent'
          ? updateAgent.mutateAsync({
              expectedRevision: latest.revision,
              knowledge: { ...latest.config.agents.agent.knowledge, [source]: next },
            })
          : updateCopilot.mutateAsync({
              expectedRevision: latest.revision,
              knowledge: { ...latest.config.agents.copilot.knowledge, [source]: next },
            })
      )
    } catch {
      // The autosave handler shows the failure toast and a stale revision is
      // refetched by the queue; show what is actually saved.
      const latest = queryClient.getQueryData(assistantQueries.settings().queryKey)
      if (latest) setKnowledge(latest.config.agents[kind].knowledge)
    } finally {
      setPending((count) => count - 1)
    }
  }

  return {
    knowledge,
    busy: update.isPending,
    isManaged: (source) =>
      isAssistantFieldManaged(managedPaths, `agents.${kind}.knowledge.${source}`),
    toggle,
  }
}

/**
 * The knowledge sources, as one grid with an Agent and a Copilot column. A
 * team-only source shows a dash for the Agent. A viewer who may not change one
 * assistant sees its column but cannot switch it.
 * It is the Sources section, the first on the Training page.
 */
export function KnowledgeSourcesCard() {
  const intl = useIntl()
  const head = useTrainingSectionHead('sources')
  const settingsQuery = useQuery(assistantQueries.settings())
  const canAgent = usePermission(PERMISSIONS.AI_CUSTOMER_MANAGE)
  const canCopilot = usePermission(PERMISSIONS.AI_TEAMMATE_MANAGE)
  const agent = useKnowledgeColumn('agent')
  const copilot = useKnowledgeColumn('copilot')

  if (settingsQuery.isError) return <KnowledgeError onRetry={() => void settingsQuery.refetch()} />
  if (!agent.knowledge || !copilot.knowledge || settingsQuery.isPending) {
    return <KnowledgeLoading />
  }

  const columns = [
    {
      kind: 'agent' as const,
      column: agent,
      allowed: canAgent,
      header: intl.formatMessage({
        id: 'automation.agent.guidance.agent.agent',
        defaultMessage: 'Agent',
      }),
      toggleLabel: (source: string) =>
        intl.formatMessage(
          { id: 'automation.knowledge.toggleAgentAria', defaultMessage: 'Agent uses {source}' },
          { source }
        ),
    },
    {
      kind: 'copilot' as const,
      column: copilot,
      allowed: canCopilot,
      header: intl.formatMessage({
        id: 'automation.agent.guidance.agent.copilot',
        defaultMessage: 'Copilot',
      }),
      toggleLabel: (source: string) =>
        intl.formatMessage(
          {
            id: 'automation.knowledge.toggleCopilotAria',
            defaultMessage: 'Copilot uses {source}',
          },
          { source }
        ),
    },
  ]

  return (
    <SettingsCard {...head} flush>
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b border-border/50 text-start text-[13px] text-muted-foreground">
            <th scope="col" className="px-4 py-3 text-start font-medium sm:px-6">
              {intl.formatMessage({
                id: 'automation.knowledge.column.source',
                defaultMessage: 'Source',
              })}
            </th>
            {columns.map(({ kind, header }) => (
              <th key={kind} scope="col" className="w-16 px-1 py-3 text-center font-medium sm:w-24">
                {header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-border/50">
          {KNOWLEDGE_SOURCE_ORDER.map((source) => {
            const meta = SOURCE_META[source]
            const label = intl.formatMessage(meta.label)
            const managed = columns.some(
              ({ kind, column }) =>
                COLUMN_SOURCES[kind].includes(source) && column.isManaged(source)
            )
            return (
              <tr key={source} data-source={source}>
                <th scope="row" className="px-4 py-3.5 text-start font-normal sm:px-6">
                  <span className="flex items-center gap-2 font-medium">
                    {label}
                    {meta.readiness === 'live' && <LiveLookupBadge />}
                  </span>
                  <span className="mt-0.5 block text-[13px] text-muted-foreground">
                    {intl.formatMessage(meta.description)}
                    {managed && (
                      <span className="block">
                        {intl.formatMessage({
                          id: 'automation.agent.managed',
                          defaultMessage:
                            'This setting is managed by your deployment configuration.',
                        })}
                      </span>
                    )}
                  </span>
                </th>
                {columns.map(({ kind, column, allowed, toggleLabel }) => (
                  <td key={kind} className="px-1 py-3.5 text-center align-middle">
                    {COLUMN_SOURCES[kind].includes(source) ? (
                      <Switch
                        checked={Boolean(column.knowledge?.[source])}
                        disabled={!allowed || column.isManaged(source) || column.busy}
                        onCheckedChange={(next) => void column.toggle(source, next)}
                        aria-label={toggleLabel(label)}
                      />
                    ) : (
                      // The Agent never reads a team-only source: a short rule, not a switch.
                      <span
                        data-not-offered=""
                        aria-hidden="true"
                        className="inline-block h-px w-2 bg-muted-foreground align-middle"
                      />
                    )}
                  </td>
                ))}
              </tr>
            )
          })}
        </tbody>
      </table>
    </SettingsCard>
  )
}
