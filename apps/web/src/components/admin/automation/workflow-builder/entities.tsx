/**
 * Shared entity options for the fullscreen workflow builder (support platform
 * §4.6): teammates, teams, tags, live SLA policies, and live attribute
 * definitions, plus the id -> display name lookups the canvas cards and
 * inspector need. One provider so the canvas and inspector all read
 * the same cached queries instead of each firing their own.
 */
import { createContext, useContext, useMemo, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useAdminTeamMembers } from '@/lib/client/hooks/use-team-members'
import { useInboxTeams } from '@/lib/client/queries/inbox-teams'
import { fetchConversationTagsFn } from '@/lib/server/functions/conversation-tags'
import { listSlaPolicyOptionsFn, type SlaPolicyOption } from '@/lib/server/functions/sla'
import { ticketQueries } from '@/lib/client/queries/inbox'
import {
  conversationAttributeQueries,
  type ConversationAttributeItem,
} from '@/lib/client/queries/conversation-attributes'
import { useUserAttributes } from '@/lib/client/hooks/use-user-attributes-queries'
import { useCompanyAttributes } from '@/lib/client/hooks/use-company-attributes-queries'
import { useLocalDateFormatter } from '@/components/ui/local-date'
import {
  toAttributeFieldDefs,
  toPersonCompanyAttributeFieldDefs,
  type EntityLabels,
  type PersonCompanyAttributeFieldDef,
} from '../workflow-graph'
import { ticketDefinition, type TicketFormField } from '@/lib/shared/tickets'
import { workflowAttributes, type ConditionAttribute } from './condition-attributes'

export interface EntityOption {
  id: string
  name: string
}

export interface WorkflowEntities {
  members: EntityOption[]
  teams: EntityOption[]
  tags: EntityOption[]
  /** Live SLA policies for the Apply-SLA picker, with their targets line. */
  slaPolicies: SlaPolicyOption[]
  /** The workspace's ticket status catalogue, read-only, for the
   *  set_ticket_status action's picker (support platform's ticket-actions
   *  extension) — reuses the same query the ticket workspace's own status
   *  picker reads (lib/client/queries/inbox.ts's ticketQueries.statuses). */
  ticketStatuses: EntityOption[]
  /** The live ticket-types registry (convergence Phase 4), for the
   *  convert_to_ticket action's optional type picker and the `ticket.type`
   *  condition field's value picker — customer-category types only (the
   *  action files customer tickets, and only a customer ticket is ever paired
   *  with the conversation a condition reads). */
  ticketTypes: EntityOption[]
  ticketFields: (EntityOption &
    Pick<ConversationAttributeItem, 'fieldType' | 'options'> & {
      visibleToCustomer?: boolean
      form?: TicketFormField
    })[]
  /** Live attribute definitions (full shape: the value editor needs field
   *  type + options, not just id/name). */
  attributes: ConversationAttributeItem[]
  conditionAttributes: ConditionAttribute[]
  /** Live user/company attribute definitions, for the person.attr.* /
   *  company.attr.* condition field groups — same role as `attributes`
   *  above, one array per registry (they're independently keyed stores). */
  personAttributes: PersonCompanyAttributeFieldDef[]
  companyAttributes: PersonCompanyAttributeFieldDef[]
  labels: EntityLabels
}

const WorkflowEntitiesContext = createContext<WorkflowEntities | null>(null)

export function useWorkflowEntities(): WorkflowEntities {
  const ctx = useContext(WorkflowEntitiesContext)
  if (!ctx) throw new Error('useWorkflowEntities must be used inside WorkflowEntitiesProvider')
  return ctx
}

/**
 * The id -> name lookups plus the date formatter, for the summaries that put a
 * legacy snooze's wake time into text. The formatter changes identity when
 * hydration ends, so it joins the labels here, in the few components that
 * build summaries, rather than in the context value, where the change would
 * re-render every consumer of the entities.
 */
export function useEntityLabels(): EntityLabels {
  const { labels } = useWorkflowEntities()
  const formatDate = useLocalDateFormatter()
  return useMemo(() => ({ ...labels, formatDate }), [labels, formatDate])
}

const toMap = (items: EntityOption[]) => new Map(items.map((i) => [i.id, i.name]))

export function WorkflowEntitiesProvider({
  children,
  missingAssignmentIds,
}: {
  children: ReactNode
  missingAssignmentIds?: string[]
}) {
  const roster = useAdminTeamMembers()
  const groups = useInboxTeams()
  const { data: members } = roster
  const { data: teams, isLoading: loadingTeams } = groups
  const confirmed =
    roster.isFetching || roster.isError || groups.isFetching || groups.isError
      ? undefined
      : missingAssignmentIds
  const { data: tags } = useQuery({
    queryKey: ['admin', 'conversation-tags', 'all'],
    queryFn: () => fetchConversationTagsFn(),
    staleTime: 60_000,
  })
  const { data: slaPolicies } = useQuery({
    queryKey: ['admin', 'sla-policy-options'],
    queryFn: () => listSlaPolicyOptionsFn(),
    staleTime: 60_000,
  })
  const { data: ticketStatuses } = useQuery(ticketQueries.statuses())
  const { data: registryTicketTypes } = useQuery(ticketQueries.types())
  const { data: registry } = useQuery({
    ...conversationAttributeQueries.registry(),
    staleTime: 60_000,
  })
  // Gated per their own domain's view permission (USER_ATTRIBUTE_VIEW /
  // COMPANY_VIEW respectively — see listUserAttributesFn/listCompanyAttributesFn),
  // same as conversationAttributeQueries.registry() above is gated CONVERSATION_VIEW:
  // each attribute-field group stays behind the read gate its own registry
  // already uses everywhere else, so a builder viewer with no company/user-
  // attribute access simply sees that group stay empty rather than erroring.
  const { data: personAttributeDefs } = useUserAttributes()
  const { data: companyAttributeDefs } = useCompanyAttributes()
  const value = useMemo<WorkflowEntities>(() => {
    const { attributes, conditionAttributes } = workflowAttributes(registry)
    const memberOptions = (members ?? []).map((m) => ({ id: m.id, name: m.name ?? 'Unnamed' }))
    const teamOptions = (teams ?? []).map((t) => ({ id: t.id, name: t.name }))
    const tagOptions = (tags ?? []).map((t) => ({ id: t.id, name: t.name }))
    const slaOptions = slaPolicies ?? []
    const ticketStatusOptions = (ticketStatuses ?? []).map((s) => ({ id: s.id, name: s.name }))
    // convert_to_ticket files CUSTOMER tickets — the picker offers only
    // customer-category types (a back-office/tracker type would fail the
    // executor's category guard at run time). Conditions, triggers and fields
    // offer every type, since a workflow also runs on a ticket with no
    // conversation.
    const allTypes = registryTicketTypes ?? []
    const typeOption = (t: (typeof allTypes)[number]) => ({
      id: t.id,
      name: t.icon ? `${t.icon} ${t.name}` : t.name,
    })
    const allCustomerTypes = allTypes.filter((t) => t.category === 'customer')
    const customerTypes = allCustomerTypes.filter((t) => !t.archived)
    const ticketTypeOptions = allCustomerTypes.map(typeOption)
    const ticketFields = [
      ...attributes.map((a) => ({
        id: `workspace.${a.key}`,
        name: a.label,
        fieldType: a.fieldType,
        options: a.options,
      })),
      ...allTypes
        .filter((t) => !t.archived)
        .flatMap((t) =>
          (t.fields ?? []).map((f) => ({
            id: `ticket_type.${t.id}.${f.key}`,
            name: `${t.name} / ${f.label}`,
            ...ticketDefinition(f),
            visibleToCustomer: f.visibleToCustomer,
            form: f,
          }))
        ),
    ]
    return {
      members: memberOptions,
      teams: teamOptions,
      tags: tagOptions,
      slaPolicies: slaOptions,
      ticketStatuses: ticketStatusOptions,
      ticketTypes: ticketTypeOptions,
      ticketFields,
      attributes,
      conditionAttributes,
      personAttributes: personAttributeDefs ?? [],
      companyAttributes: companyAttributeDefs ?? [],
      labels: {
        missingAssignmentIds: confirmed && new Set(confirmed),
        // A missing map means the labels haven't arrived yet. An empty map
        // would make cards display the raw IDs as if the records were gone.
        members: members && toMap(memberOptions),
        teams: loadingTeams || !teams ? undefined : toMap(teamOptions),
        tags: tags && toMap(tagOptions),
        slaPolicies: slaPolicies && toMap(slaOptions),
        attributes: toAttributeFieldDefs(conditionAttributes),
        personAttributes: toPersonCompanyAttributeFieldDefs(personAttributeDefs ?? []),
        companyAttributes: toPersonCompanyAttributeFieldDefs(companyAttributeDefs ?? []),
        ticketFields: toMap(ticketFields),
        ticketStatuses: ticketStatuses && toMap(ticketStatusOptions),
        ticketTypes: registryTicketTypes && toMap(allTypes.map(typeOption)),
        defaultTicketTypeId: (customerTypes.find((t) => t.isDefault) ?? customerTypes[0])?.id,
      },
    }
  }, [
    members,
    teams,
    confirmed,
    loadingTeams,
    tags,
    slaPolicies,
    ticketStatuses,
    registryTicketTypes,
    registry,
    personAttributeDefs,
    companyAttributeDefs,
  ])

  return (
    <WorkflowEntitiesContext.Provider value={value}>{children}</WorkflowEntitiesContext.Provider>
  )
}
