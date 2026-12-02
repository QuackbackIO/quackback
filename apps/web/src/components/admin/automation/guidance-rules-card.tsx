import { useEffect, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useIntl } from 'react-intl'
import { toast } from 'sonner'
import {
  DndContext,
  closestCenter,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core'
import {
  arrayMove,
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { Bars3Icon } from '@heroicons/react/24/solid'
import { NewButton } from '@/components/shared/new-button'
import { SettingsList, SettingsListRow } from '@/components/admin/settings/settings-list'
import { SettingsCard } from '@/components/admin/settings/settings-card'
import { ConfirmDialog } from '@/components/shared/confirm-dialog'
import { SearchInput } from '@/components/shared/search-input'
import { Badge } from '@/components/ui/badge'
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
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { Switch } from '@/components/ui/switch'
import { SettingRow } from '@/components/admin/settings/setting-row'
import { Textarea } from '@/components/ui/textarea'
import { assistantQueries } from '@/lib/client/queries/assistant'
import {
  type GuidanceRuleInput,
  useCreateGuidanceRule,
  useDeleteGuidanceRule,
  useReorderGuidanceRules,
  useUpdateGuidanceRule,
} from '@/lib/client/mutations/assistant'
import { usePermission } from '@/lib/client/hooks/use-permission'
import { PERMISSIONS, type PermissionKey } from '@/lib/shared/permissions'
import { canChangeAiItem } from '@/lib/shared/ai-permissions'
import {
  guidanceManagedSides,
  type AssistantAvailability,
} from '@/lib/shared/assistant/availability'
import {
  ASSISTANT_GUIDANCE_APPLIES_WHEN_MAX_LENGTH,
  ASSISTANT_GUIDANCE_INSTRUCTION_MAX_LENGTH,
  ASSISTANT_GUIDANCE_NAME_MAX_LENGTH,
} from '@/lib/shared/assistant/guidance'
import type { AssistantGuidanceRule } from '@/lib/server/domains/assistant/guidance.service'
import { useUnsavedChanges } from './assistant-form'
import { AgentCopilotSwitches } from './agent-copilot-switches'

const FALLBACK_CHAR_BUDGET = 4_000

type GuidanceSearchRule = Pick<AssistantGuidanceRule, 'name' | 'appliesWhen' | 'instruction'>

export function guidanceRuleMatchesQuery(rule: GuidanceSearchRule, query: string): boolean {
  const normalizedQuery = query.trim().toLocaleLowerCase()
  if (!normalizedQuery) return true
  return [rule.name, rule.appliesWhen ?? '', rule.instruction].some((value) =>
    value.toLocaleLowerCase().includes(normalizedQuery)
  )
}

function ruleInput(rule: AssistantGuidanceRule): GuidanceRuleInput {
  return {
    name: rule.name,
    appliesWhen: rule.appliesWhen,
    instruction: rule.instruction,
    availability: rule.availability,
    enabled: rule.enabled,
    priority: rule.priority,
  }
}

/**
 * Characters of enabled guidance each assistant carries. The budget is per
 * assistant, as at runtime: a turn only gets the rules for its assistant.
 */
export function guidanceCharsBySide(
  rules: ReadonlyArray<Pick<AssistantGuidanceRule, 'enabled' | 'instruction' | 'availability'>>
): AssistantAvailabilityCounts {
  const counts = { agent: 0, copilot: 0 }
  for (const rule of rules) {
    if (!rule.enabled) continue
    if (rule.availability.agent) counts.agent += rule.instruction.length
    if (rule.availability.copilot) counts.copilot += rule.instruction.length
  }
  return counts
}

type AssistantAvailabilityCounts = { agent: number; copilot: number }

/** The fuller of the two assistants' budgets: the one that limits what fits. */
function fullest(counts: AssistantAvailabilityCounts): number {
  return Math.max(counts.agent, counts.copilot)
}

/**
 * One shared list of guidance for the Agent and Copilot. A rule on one side
 * only says so; a side the viewer does not manage cannot be switched, and a
 * rule on such a side cannot be changed (the server enforces both).
 */
export function GuidanceRulesCard() {
  const intl = useIntl()
  const canAgent = usePermission(PERMISSIONS.AI_CUSTOMER_MANAGE)
  const canCopilot = usePermission(PERMISSIONS.AI_TEAMMATE_MANAGE)
  const held = new Set<PermissionKey>([
    ...(canAgent ? [PERMISSIONS.AI_CUSTOMER_MANAGE] : []),
    ...(canCopilot ? [PERMISSIONS.AI_TEAMMATE_MANAGE] : []),
  ])
  // The same sides the server checks, a legacy Home chat rule's included.
  const canEdit = (rule: AssistantGuidanceRule) =>
    canChangeAiItem(held, guidanceManagedSides(rule), null)
  const rulesQuery = useQuery(assistantQueries.guidanceRules())
  const statsQuery = useQuery(assistantQueries.guidanceRuleStats())
  const createRule = useCreateGuidanceRule()
  const updateRule = useUpdateGuidanceRule()
  const deleteRule = useDeleteGuidanceRule()
  const reorderRules = useReorderGuidanceRules()
  const [rules, setRules] = useState<AssistantGuidanceRule[]>([])
  const [query, setQuery] = useState('')
  const [editingRule, setEditingRule] = useState<AssistantGuidanceRule | null>(null)
  const [dialogOpen, setDialogOpen] = useState(false)
  const [deletingRule, setDeletingRule] = useState<AssistantGuidanceRule | null>(null)
  const [announcement, setAnnouncement] = useState('')
  const sensors = useSensors(
    useSensor(PointerSensor),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates })
  )

  useEffect(() => {
    if (rulesQuery.data) setRules(rulesQuery.data.rules)
  }, [rulesQuery.data])

  if (rulesQuery.isError) {
    return (
      <SettingsCard
        title={intl.formatMessage({
          id: 'automation.agent.guidance.title',
          defaultMessage: 'Situational guidance',
        })}
      >
        <div className="flex flex-col items-start gap-3">
          <p role="alert" className="text-sm text-destructive">
            {intl.formatMessage({
              id: 'automation.agent.guidance.loadError',
              defaultMessage: 'Guidance could not be loaded.',
            })}
          </p>
          <Button variant="outline" size="sm" onClick={() => void rulesQuery.refetch()}>
            {intl.formatMessage({ id: 'automation.agent.retry', defaultMessage: 'Try again' })}
          </Button>
        </div>
      </SettingsCard>
    )
  }

  if (rulesQuery.isPending) {
    return (
      <SettingsCard
        title={intl.formatMessage({
          id: 'automation.agent.guidance.title',
          defaultMessage: 'Situational guidance',
        })}
      >
        <p role="status" className="text-sm text-muted-foreground">
          {intl.formatMessage({
            id: 'automation.agent.guidance.loading',
            defaultMessage: 'Loading guidance…',
          })}
        </p>
      </SettingsCard>
    )
  }

  // One list for both assistants. A legacy Home chat rule is on neither and is
  // not shown here, as before.
  const listedRules = rules.filter((rule) => rule.availability.agent || rule.availability.copilot)
  const filteredRules = listedRules.filter((rule) => guidanceRuleMatchesQuery(rule, query))
  const charBudget = rulesQuery.data.charBudget ?? FALLBACK_CHAR_BUDGET
  const charsBySide = guidanceCharsBySide(listedRules)

  async function toggleEnabled(rule: AssistantGuidanceRule) {
    // Only the switch: re-sending the cached row would write back whatever
    // availability the list last loaded, over a newer change.
    const next = { enabled: !rule.enabled }
    setRules((current) =>
      current.map((candidate) =>
        candidate.id === rule.id ? { ...candidate, enabled: next.enabled } : candidate
      )
    )
    try {
      await updateRule.mutateAsync({ id: rule.id, ...next })
    } catch {
      setRules((current) =>
        current.map((candidate) =>
          candidate.id === rule.id ? { ...candidate, enabled: rule.enabled } : candidate
        )
      )
      toast.error(
        intl.formatMessage({
          id: 'automation.agent.guidance.updateError',
          defaultMessage: 'Guidance could not be updated.',
        })
      )
    }
  }

  async function reorder(
    rule: AssistantGuidanceRule,
    nextOrder: AssistantGuidanceRule[],
    target: number
  ) {
    const previous = rules
    // Weave the reordered list back in without disturbing unlisted rows, then
    // persist the listed rules' new order.
    let cursor = 0
    const listed = new Set(nextOrder.map((candidate) => candidate.id))
    const next = rules.map((candidate) =>
      listed.has(candidate.id) ? nextOrder[cursor++] : candidate
    )
    setRules(next)
    try {
      await reorderRules.mutateAsync(nextOrder.map((candidate) => candidate.id))
      setAnnouncement(
        intl.formatMessage(
          {
            id: 'automation.agent.guidance.moved',
            defaultMessage: '{name} moved to position {position}.',
          },
          { name: rule.name, position: target + 1 }
        )
      )
    } catch {
      setRules(previous)
      toast.error(
        intl.formatMessage({
          id: 'automation.agent.guidance.reorderError',
          defaultMessage: 'Guidance could not be reordered.',
        })
      )
    }
  }

  async function saveRule(input: GuidanceRuleInput) {
    if (editingRule) {
      // Send the assistants only when they were changed here, so an edit to
      // the wording never writes back a stale availability.
      const { availability, ...fields } = input
      const changed =
        availability.agent !== editingRule.availability.agent ||
        availability.copilot !== editingRule.availability.copilot
      const savedRule = await updateRule.mutateAsync({
        id: editingRule.id,
        ...fields,
        ...(changed ? { availability } : {}),
      })
      if (savedRule) {
        setRules((current) =>
          current.map((candidate) => (candidate.id === editingRule.id ? savedRule : candidate))
        )
      }
    } else {
      const savedRule = await createRule.mutateAsync(input)
      setRules((current) => [...current, savedRule])
    }
  }

  async function confirmDelete() {
    if (!deletingRule) return
    try {
      await deleteRule.mutateAsync(deletingRule.id)
      setRules((current) => current.filter((rule) => rule.id !== deletingRule.id))
      setDeletingRule(null)
    } catch {
      toast.error(
        intl.formatMessage({
          id: 'automation.agent.guidance.deleteError',
          defaultMessage: 'Guidance could not be deleted.',
        })
      )
    }
  }

  // Moving a rule moves it for every assistant it serves, so reordering takes
  // the permission of every assistant in the list.
  const reorderLocked =
    Boolean(query.trim()) || reorderRules.isPending || !listedRules.every(canEdit)

  function openNew() {
    setEditingRule(null)
    setDialogOpen(true)
  }

  function handleDragEnd(event: DragEndEvent) {
    const { active, over } = event
    if (!over || active.id === over.id || query.trim()) return
    if (reorderLocked) return
    const from = listedRules.findIndex((rule) => rule.id === active.id)
    const to = listedRules.findIndex((rule) => rule.id === over.id)
    if (from < 0 || to < 0) return
    void reorder(listedRules[from], arrayMove(listedRules, from, to), to)
  }

  const newButtonLabel = intl.formatMessage({
    id: 'automation.agent.guidance.add',
    defaultMessage: 'New guidance',
  })

  return (
    <>
      <SettingsCard
        flush
        title={intl.formatMessage({
          id: 'automation.agent.guidance.title',
          defaultMessage: 'Situational guidance',
        })}
        description={intl.formatMessage({
          id: 'automation.agent.guidance.description',
          defaultMessage: 'What Quackback AI does when a conversation matches a situation.',
        })}
        action={
          <NewButton noun="guidance" onClick={openNew} className="min-h-11 sm:min-h-8">
            {newButtonLabel}
          </NewButton>
        }
      >
        {listedRules.length > 0 && (
          <div className="px-4 py-3 sm:px-6">
            <SearchInput
              value={query}
              onChange={setQuery}
              placeholder={intl.formatMessage({
                id: 'automation.agent.guidance.search',
                defaultMessage: 'Search guidance…',
              })}
            />
          </div>
        )}

        {listedRules.length === 0 ? (
          <div className="px-4 pb-4 sm:px-6 sm:pb-6">
            <div className="rounded-lg border border-dashed border-border/70 p-5">
              <p className="text-sm font-medium">
                {intl.formatMessage({
                  id: 'automation.agent.guidance.emptyTitle',
                  defaultMessage: 'Add guidance for a specific situation',
                })}
              </p>
              <p className="mt-1 text-xs text-muted-foreground">
                {intl.formatMessage({
                  id: 'automation.agent.guidance.emptyDescription',
                  defaultMessage:
                    'For example, when a customer asks about refunds, explain the 30-day policy before sharing the relevant help center article.',
                })}
              </p>
              <NewButton noun="guidance" onClick={openNew} className="mt-4 min-h-11 sm:min-h-8">
                {newButtonLabel}
              </NewButton>
            </div>
          </div>
        ) : filteredRules.length === 0 ? (
          <p className="px-4 py-5 text-center text-sm text-muted-foreground sm:px-6">
            {intl.formatMessage(
              {
                id: 'automation.agent.guidance.noResults',
                defaultMessage: 'No guidance matches "{query}".',
              },
              { query: query.trim() }
            )}
          </p>
        ) : (
          <DndContext
            sensors={sensors}
            collisionDetection={closestCenter}
            onDragEnd={handleDragEnd}
          >
            <SortableContext
              items={filteredRules.map((rule) => rule.id)}
              strategy={verticalListSortingStrategy}
            >
              <SettingsList className="border-t border-border/50">
                {filteredRules.map((rule) => (
                  <SortableGuidanceRow
                    key={rule.id}
                    rule={rule}
                    stat={statsQuery.data?.[rule.id]}
                    reorderDisabled={reorderLocked}
                    editable={canEdit(rule)}
                    onToggle={() => void toggleEnabled(rule)}
                    onEdit={() => {
                      setEditingRule(rule)
                      setDialogOpen(true)
                    }}
                    onDelete={() => setDeletingRule(rule)}
                  />
                ))}
              </SettingsList>
            </SortableContext>
          </DndContext>
        )}

        <div className="flex flex-col gap-1 border-t border-border/50 px-4 py-3 text-xs text-muted-foreground sm:flex-row sm:items-center sm:justify-between sm:px-6">
          <span>
            {intl.formatMessage(
              {
                id: 'automation.agent.guidance.budget',
                defaultMessage: '{used} of {total} characters across enabled guidance',
              },
              {
                used: intl.formatNumber(fullest(charsBySide)),
                total: intl.formatNumber(charBudget),
              }
            )}
          </span>
          {query.trim() && (
            <span>
              {intl.formatMessage({
                id: 'automation.agent.guidance.reorderSearch',
                defaultMessage: 'Clear search to change the order.',
              })}
            </span>
          )}
        </div>
        {statsQuery.isError && (
          <div className="flex items-center justify-between gap-3 px-4 pb-3 sm:px-6">
            <p role="alert" className="text-xs text-muted-foreground">
              {intl.formatMessage({
                id: 'automation.agent.guidance.statsError',
                defaultMessage: 'Application history could not be loaded.',
              })}
            </p>
            <Button variant="ghost" size="sm" onClick={() => void statsQuery.refetch()}>
              {intl.formatMessage({ id: 'automation.agent.retry', defaultMessage: 'Try again' })}
            </Button>
          </div>
        )}
        <p className="sr-only" role="status" aria-live="polite">
          {announcement}
        </p>
      </SettingsCard>

      <GuidanceRuleDialog
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        rule={editingRule}
        canAgent={canAgent}
        canCopilot={canCopilot}
        editable={editingRule ? canEdit(editingRule) : true}
        defaultPriority={rules.length}
        enabledCharsExcludingSelf={guidanceCharsBySide(
          listedRules.filter((candidate) => candidate.id !== editingRule?.id)
        )}
        charBudget={charBudget}
        onSave={saveRule}
      />

      <ConfirmDialog
        open={Boolean(deletingRule)}
        onOpenChange={(open) => {
          if (!open) setDeletingRule(null)
        }}
        title={intl.formatMessage({
          id: 'automation.agent.guidance.deleteTitle',
          defaultMessage: 'Delete guidance?',
        })}
        description={intl.formatMessage(
          {
            id: 'automation.agent.guidance.deleteDescription',
            defaultMessage: '"{name}" will no longer be used. This cannot be undone.',
          },
          { name: deletingRule?.name ?? '' }
        )}
        confirmLabel={intl.formatMessage({
          id: 'automation.agent.guidance.deleteConfirm',
          defaultMessage: 'Delete guidance',
        })}
        cancelLabel={intl.formatMessage({
          id: 'automation.common.cancel',
          defaultMessage: 'Cancel',
        })}
        variant="destructive"
        isPending={deleteRule.isPending}
        onConfirm={confirmDelete}
      />
    </>
  )
}

function SortableGuidanceRow({
  rule,
  stat,
  reorderDisabled,
  editable,
  onToggle,
  onEdit,
  onDelete,
}: {
  rule: AssistantGuidanceRule
  stat: { applied: number; lastAppliedAt: Date | string | null } | undefined
  reorderDisabled: boolean
  /** False when the rule is on an assistant the viewer does not manage. */
  editable: boolean
  onToggle: () => void
  onEdit: () => void
  onDelete: () => void
}) {
  const intl = useIntl()
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: rule.id,
    disabled: reorderDisabled,
  })
  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.5 : 1,
  }
  const applied = stat?.applied ?? 0
  const lastApplied = stat?.lastAppliedAt
    ? intl.formatMessage(
        { id: 'automation.agent.guidance.lastApplied', defaultMessage: 'Last applied {date}' },
        { date: intl.formatDate(stat.lastAppliedAt, { dateStyle: 'medium', timeStyle: 'short' }) }
      )
    : undefined

  return (
    <div ref={setNodeRef} style={style}>
      <SettingsListRow
        grip={
          <button
            type="button"
            {...attributes}
            {...listeners}
            disabled={reorderDisabled}
            aria-label={intl.formatMessage(
              { id: 'automation.agent.guidance.reorder', defaultMessage: 'Reorder {name}' },
              { name: rule.name }
            )}
            className="touch-none cursor-grab active:cursor-grabbing disabled:cursor-default disabled:opacity-40"
          >
            <Bars3Icon className="size-4 text-muted-foreground/70" />
          </button>
        }
        title={rule.name}
        badges={
          <>
            <Badge variant="outline" size="sm">
              {rule.appliesWhen
                ? intl.formatMessage({
                    id: 'automation.agent.guidance.conditional',
                    defaultMessage: 'Conditional',
                  })
                : intl.formatMessage({
                    id: 'automation.agent.guidance.alwaysOn',
                    defaultMessage: 'Always on',
                  })}
            </Badge>
            {rule.availability.agent && !rule.availability.copilot && (
              <Badge variant="outline" size="sm">
                {intl.formatMessage({
                  id: 'automation.agent.guidance.agentOnly',
                  defaultMessage: 'Agent only',
                })}
              </Badge>
            )}
            {rule.availability.copilot && !rule.availability.agent && (
              <Badge variant="outline" size="sm">
                {intl.formatMessage({
                  id: 'automation.agent.guidance.copilotOnly',
                  defaultMessage: 'Copilot only',
                })}
              </Badge>
            )}
          </>
        }
        meta={
          rule.appliesWhen ??
          intl.formatMessage({
            id: 'automation.agent.guidance.everyConversation',
            defaultMessage: 'Every conversation',
          })
        }
        trailing={
          <>
            <span className="hidden sm:inline" title={lastApplied}>
              {applied > 0
                ? intl.formatMessage(
                    {
                      id: 'automation.agent.guidance.applied',
                      defaultMessage: 'Applied {count, plural, one {# time} other {# times}}',
                    },
                    { count: applied }
                  )
                : intl.formatMessage({
                    id: 'automation.agent.guidance.neverApplied',
                    defaultMessage: 'Not applied yet',
                  })}
            </span>
            <Switch
              checked={rule.enabled}
              disabled={!editable}
              onCheckedChange={onToggle}
              aria-label={intl.formatMessage(
                { id: 'automation.agent.guidance.enableAria', defaultMessage: 'Enable {name}' },
                { name: rule.name }
              )}
            />
          </>
        }
        actions={[
          {
            label: intl.formatMessage({
              id: 'automation.agent.guidance.edit',
              defaultMessage: 'Edit',
            }),
            onSelect: onEdit,
          },
          ...(editable
            ? [
                {
                  label: intl.formatMessage({
                    id: 'automation.agent.guidance.delete',
                    defaultMessage: 'Delete',
                  }),
                  onSelect: onDelete,
                  destructive: true,
                },
              ]
            : []),
        ]}
      />
    </div>
  )
}

function GuidanceRuleDialog({
  open,
  onOpenChange,
  rule,
  canAgent,
  canCopilot,
  editable,
  defaultPriority,
  enabledCharsExcludingSelf,
  charBudget,
  onSave,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  rule: AssistantGuidanceRule | null
  canAgent: boolean
  canCopilot: boolean
  /** False when the rule is on an assistant the viewer does not manage: it is shown, not saved. */
  editable: boolean
  defaultPriority: number
  enabledCharsExcludingSelf: AssistantAvailabilityCounts
  charBudget: number
  onSave: (input: GuidanceRuleInput) => Promise<void>
}) {
  const intl = useIntl()
  const errorSummaryRef = useRef<HTMLDivElement>(null)
  const [name, setName] = useState('')
  const [conditionMode, setConditionMode] = useState<'always' | 'conditional'>('always')
  const [appliesWhen, setAppliesWhen] = useState('')
  const [instruction, setInstruction] = useState('')
  // Which assistants use the rule. A new rule goes to every assistant the
  // viewer manages; a side they do not manage cannot be switched.
  const defaultAvailability: AssistantAvailability = { agent: canAgent, copilot: canCopilot }
  const [availability, setAvailability] = useState<AssistantAvailability>(defaultAvailability)
  const [enabled, setEnabled] = useState(true)
  const [priority, setPriority] = useState(0)
  const [error, setError] = useState('')
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (!open) return
    setName(rule?.name ?? '')
    setConditionMode(rule?.appliesWhen ? 'conditional' : 'always')
    setAppliesWhen(rule?.appliesWhen ?? '')
    setInstruction(rule?.instruction ?? '')
    setAvailability(rule?.availability ?? { agent: canAgent, copilot: canCopilot })
    setEnabled(rule?.enabled ?? true)
    setPriority(rule?.priority ?? defaultPriority)
    setError('')
    setErrors({})
  }, [open, rule, canAgent, canCopilot, defaultPriority])

  const initial: GuidanceRuleInput = rule
    ? ruleInput(rule)
    : {
        name: '',
        appliesWhen: null,
        instruction: '',
        availability: defaultAvailability,
        enabled: true,
        priority: defaultPriority,
      }
  const current: GuidanceRuleInput = {
    name,
    appliesWhen: conditionMode === 'conditional' ? appliesWhen : null,
    instruction,
    availability,
    enabled,
    priority,
  }
  const dirty = open && JSON.stringify(current) !== JSON.stringify(initial)
  useUnsavedChanges(dirty, 'guidance')

  // The budget is per assistant: the fuller of the ones this rule is on.
  const own = enabled ? instruction.length : 0
  const liveTotal = Math.max(
    availability.agent ? enabledCharsExcludingSelf.agent + own : 0,
    availability.copilot ? enabledCharsExcludingSelf.copilot + own : 0,
    fullest(enabledCharsExcludingSelf)
  )
  const overBudget =
    (availability.agent && enabledCharsExcludingSelf.agent + own > charBudget) ||
    (availability.copilot && enabledCharsExcludingSelf.copilot + own > charBudget)

  async function submit(event: React.FormEvent) {
    event.preventDefault()
    const nextErrors: Record<string, string> = {}
    if (!name.trim()) {
      nextErrors.name = intl.formatMessage({
        id: 'automation.agent.guidance.nameRequired',
        defaultMessage: 'Enter a name for this guidance.',
      })
    } else if (name.length > ASSISTANT_GUIDANCE_NAME_MAX_LENGTH) {
      nextErrors.name = intl.formatMessage({
        id: 'automation.agent.guidance.nameTooLong',
        defaultMessage: 'Use 80 characters or fewer.',
      })
    }
    if (conditionMode === 'conditional' && !appliesWhen.trim()) {
      nextErrors.appliesWhen = intl.formatMessage({
        id: 'automation.agent.guidance.conditionRequired',
        defaultMessage: 'Describe when this guidance should apply.',
      })
    } else if (appliesWhen.length > ASSISTANT_GUIDANCE_APPLIES_WHEN_MAX_LENGTH) {
      nextErrors.appliesWhen = intl.formatMessage({
        id: 'automation.agent.guidance.conditionTooLong',
        defaultMessage: 'Use 500 characters or fewer.',
      })
    }
    if (!instruction.trim()) {
      nextErrors.instruction = intl.formatMessage({
        id: 'automation.agent.guidance.instructionRequired',
        defaultMessage: 'Describe what Quackback AI should do.',
      })
    } else if (instruction.length > ASSISTANT_GUIDANCE_INSTRUCTION_MAX_LENGTH) {
      nextErrors.instruction = intl.formatMessage({
        id: 'automation.agent.guidance.instructionTooLong',
        defaultMessage: 'Use 1,000 characters or fewer.',
      })
    }
    if (!availability.agent && !availability.copilot) {
      nextErrors.availability = intl.formatMessage({
        id: 'automation.agent.guidance.availabilityRequired',
        defaultMessage: 'Turn on Agent, Copilot or both.',
      })
    }
    if (overBudget) {
      nextErrors.budget = intl.formatMessage({
        id: 'automation.agent.guidance.budgetExceeded',
        defaultMessage: 'Shorten or disable guidance before saving to stay within the budget.',
      })
    }
    setErrors(nextErrors)
    if (Object.keys(nextErrors).length > 0) {
      requestAnimationFrame(() => errorSummaryRef.current?.focus())
      return
    }

    setSaving(true)
    setError('')
    try {
      await onSave({
        ...current,
        name: name.trim(),
        appliesWhen: conditionMode === 'conditional' ? appliesWhen.trim() : null,
        instruction: instruction.trim(),
      })
      onOpenChange(false)
    } catch {
      setError(
        intl.formatMessage({
          id: 'automation.agent.guidance.saveError',
          defaultMessage: 'Guidance could not be saved. Your draft is still here.',
        })
      )
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>
            {rule
              ? intl.formatMessage({
                  id: 'automation.agent.guidance.editTitle',
                  defaultMessage: 'Edit guidance',
                })
              : intl.formatMessage({
                  id: 'automation.agent.guidance.addTitle',
                  defaultMessage: 'New guidance',
                })}
          </DialogTitle>
        </DialogHeader>

        <form onSubmit={submit} className="space-y-5">
          {Object.keys(errors).length > 1 && (
            <div
              ref={errorSummaryRef}
              tabIndex={-1}
              role="alert"
              className="rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {intl.formatMessage({
                id: 'automation.agent.guidance.validationSummary',
                defaultMessage: 'Review the highlighted fields before saving.',
              })}
            </div>
          )}

          <div className="space-y-2">
            <Label htmlFor="guidance-name">
              {intl.formatMessage({
                id: 'automation.agent.guidance.nameLabel',
                defaultMessage: 'Name this guidance',
              })}
            </Label>
            <Input
              id="guidance-name"
              value={name}
              aria-invalid={Boolean(errors.name)}
              aria-describedby={errors.name ? 'guidance-name-error' : undefined}
              onChange={(event) => setName(event.target.value)}
            />
            {errors.name && (
              <p id="guidance-name-error" className="text-xs text-destructive">
                {errors.name}
              </p>
            )}
          </div>

          <fieldset className="space-y-3">
            <legend className="text-sm font-medium">
              {intl.formatMessage({
                id: 'automation.agent.guidance.conditionLabel',
                defaultMessage: 'When should this apply?',
              })}
            </legend>
            <RadioGroup
              value={conditionMode}
              onValueChange={(value) => setConditionMode(value as 'always' | 'conditional')}
              className="gap-2"
            >
              <label className="flex min-h-11 cursor-pointer items-center gap-3 rounded-lg border p-3">
                <RadioGroupItem value="always" />
                <span className="text-sm">
                  {intl.formatMessage({
                    id: 'automation.agent.guidance.alwaysOption',
                    defaultMessage: 'Apply to every conversation',
                  })}
                </span>
              </label>
              <label className="flex min-h-11 cursor-pointer items-center gap-3 rounded-lg border p-3">
                <RadioGroupItem value="conditional" />
                <span className="text-sm">
                  {intl.formatMessage({
                    id: 'automation.agent.guidance.conditionalOption',
                    defaultMessage: 'Apply only in a described situation',
                  })}
                </span>
              </label>
            </RadioGroup>
            {conditionMode === 'conditional' && (
              <div className="space-y-2">
                <Textarea
                  id="guidance-condition"
                  value={appliesWhen}
                  rows={3}
                  aria-label={intl.formatMessage({
                    id: 'automation.agent.guidance.conditionLabel',
                    defaultMessage: 'When should this apply?',
                  })}
                  aria-invalid={Boolean(errors.appliesWhen)}
                  aria-describedby="guidance-condition-count guidance-condition-help"
                  placeholder={intl.formatMessage({
                    id: 'automation.agent.guidance.conditionPlaceholder',
                    defaultMessage:
                      'For example: When a customer asks about refunds or cancelling a paid plan.',
                  })}
                  onChange={(event) => setAppliesWhen(event.target.value)}
                />
                <div className="flex items-start justify-between gap-3">
                  <p id="guidance-condition-help" className="text-xs text-muted-foreground">
                    {intl.formatMessage({
                      id: 'automation.agent.guidance.conditionHelp',
                      defaultMessage: 'Conditions are interpreted from the conversation.',
                    })}
                  </p>
                  <span
                    id="guidance-condition-count"
                    className="shrink-0 text-xs tabular-nums text-muted-foreground"
                  >
                    {appliesWhen.length} / {ASSISTANT_GUIDANCE_APPLIES_WHEN_MAX_LENGTH}
                  </span>
                </div>
                {errors.appliesWhen && (
                  <p className="text-xs text-destructive">{errors.appliesWhen}</p>
                )}
              </div>
            )}
          </fieldset>

          <div className="space-y-2">
            <Label htmlFor="guidance-instruction">
              {intl.formatMessage({
                id: 'automation.agent.guidance.instructionLabel',
                defaultMessage: 'What should Quackback AI do?',
              })}
            </Label>
            <Textarea
              id="guidance-instruction"
              value={instruction}
              rows={5}
              aria-invalid={Boolean(errors.instruction)}
              aria-describedby="guidance-instruction-count"
              placeholder={intl.formatMessage({
                id: 'automation.agent.guidance.instructionPlaceholder',
                defaultMessage:
                  'For example: Explain the 30-day refund policy before sharing the relevant help center article.',
              })}
              onChange={(event) => setInstruction(event.target.value)}
            />
            <p
              id="guidance-instruction-count"
              className="text-end text-xs tabular-nums text-muted-foreground"
            >
              {instruction.length} / {ASSISTANT_GUIDANCE_INSTRUCTION_MAX_LENGTH}
            </p>
            {errors.instruction && <p className="text-xs text-destructive">{errors.instruction}</p>}
            <p
              className={overBudget ? 'text-xs text-destructive' : 'text-xs text-muted-foreground'}
            >
              {intl.formatMessage(
                {
                  id: 'automation.agent.guidance.budget',
                  defaultMessage: '{used} of {total} characters across enabled guidance',
                },
                { used: liveTotal, total: charBudget }
              )}
            </p>
            {errors.budget && (
              <p role="alert" className="text-xs text-destructive">
                {errors.budget}
              </p>
            )}
          </div>

          <div className="space-y-2">
            <p className="text-sm font-medium">
              {intl.formatMessage({
                id: 'automation.agent.guidance.usedByLabel',
                defaultMessage: 'Used by',
              })}
            </p>
            <AgentCopilotSwitches
              value={availability}
              onChange={setAvailability}
              disabled={{ agent: !canAgent || !editable, copilot: !canCopilot || !editable }}
            />
            {errors.availability && (
              <p className="text-xs text-destructive">{errors.availability}</p>
            )}
          </div>

          <SettingRow
            label={intl.formatMessage({
              id: 'automation.agent.guidance.enabledLabel',
              defaultMessage: 'Enabled',
            })}
            htmlFor="guidance-enabled"
            description={intl.formatMessage({
              id: 'automation.agent.guidance.enabledHelp',
              defaultMessage: 'Disabled guidance remains saved but is not applied.',
            })}
            control={
              <Switch
                id="guidance-enabled"
                checked={enabled}
                disabled={!editable}
                onCheckedChange={setEnabled}
              />
            }
          />

          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}

          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              {intl.formatMessage({ id: 'automation.common.cancel', defaultMessage: 'Cancel' })}
            </Button>
            <Button type="submit" disabled={saving || !editable}>
              {saving
                ? intl.formatMessage({
                    id: 'automation.agent.save.savingButton',
                    defaultMessage: 'Saving…',
                  })
                : rule
                  ? intl.formatMessage({
                      id: 'automation.agent.save.button',
                      defaultMessage: 'Save changes',
                    })
                  : intl.formatMessage({
                      id: 'automation.agent.guidance.addConfirm',
                      defaultMessage: 'Create guidance',
                    })}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
