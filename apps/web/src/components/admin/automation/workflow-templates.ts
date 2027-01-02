/**
 * Starter templates for the workflow gallery. Each payload matches
 * `createWorkflowFn` and must stay valid against `workflowGraphSchema`.
 *
 * Workspace-specific refs (team, SLA, tag, attribute, option id) ship as
 * needs-setup sentinels or empty option values — never as a bare literal
 * that looks live. See `assertTemplateRefsAreSentinels`.
 */
import { routingMessages as R } from './workflow-builder/routing-messages'
import type { TemplateIconName } from './workflow-template-icon'
import { workflowMessages as M } from './workflow-messages'
import {
  NEEDS_SETUP_POLICY,
  NEEDS_SETUP_TAG,
  NEEDS_SETUP_ATTRIBUTE,
} from '@/lib/shared/workflows/template-references'
import type { IntlShape, MessageDescriptor } from 'react-intl'
import {
  isNeedsSetupRef,
  NEEDS_SETUP_TEAM,
  triggerText,
  type BlockBody,
  type GraphAction,
  type GraphCondition,
  type TriggerType,
  type WorkflowGraphJson,
} from './workflow-graph'

export type WorkflowTemplateCategory = 'messages' | 'routing' | 'priority' | 'follow_up'

export const WORKFLOW_TEMPLATE_CATEGORIES: {
  key: WorkflowTemplateCategory
  label: MessageDescriptor
}[] = [
  { key: 'routing', label: { id: 'automation.templates.cat.routing', defaultMessage: 'Routing' } },
  {
    key: 'messages',
    label: { id: 'admin.automation.templates.messages', defaultMessage: 'Messages' },
  },
  {
    key: 'priority',
    label: { id: 'admin.automation.templates.priority', defaultMessage: 'Priority' },
  },
  {
    key: 'follow_up',
    label: { id: 'admin.automation.templates.followUp', defaultMessage: 'Follow-up' },
  },
]

export interface WorkflowTemplatePayload {
  name: string
  class: 'customer_facing' | 'background'
  triggerType: TriggerType | 'date.reached'
  triggerSettings?: Record<string, unknown>
  graph: WorkflowGraphJson
}

export interface WorkflowTemplate {
  id: string
  title: MessageDescriptor
  /** One-line benefit under the title. */
  benefit: MessageDescriptor
  categories: WorkflowTemplateCategory[]
  icon: TemplateIconName
  /** Localized synonyms for terms that do not fit on a card. */
  searchTerms?: MessageDescriptor
  preview: {
    when: MessageDescriptor
    then: MessageDescriptor
    setup?: MessageDescriptor
  }
  notificationMessage?: MessageDescriptor
  payload: WorkflowTemplatePayload
}

const OTHERWISE = { key: 'everything_else', condition: {}, otherwise: true } as const

function body(text: string): BlockBody {
  return { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] }
}

function unsetAttr(key: string): GraphCondition {
  return { field: `conversation.attr.${key}`, op: 'eq', value: '' }
}

/** One unresolved team per path. Only the final, explicit fallback is
 * unconditional. Ordinary blank rules still need configuring before publish. */
export function assignmentGraph(
  paths: { key: string; condition: GraphCondition }[]
): WorkflowGraphJson {
  const branches = [...paths, OTHERWISE]
  return {
    nodes: [
      { id: 'trigger', type: 'trigger' },
      { id: 'route', type: 'branch', branches },
      ...branches.map((_, i) => ({
        id: `assign_${i}`,
        type: 'action' as const,
        action: { type: 'assign_team' as const, teamId: NEEDS_SETUP_TEAM },
      })),
    ],
    edges: [
      { from: 'trigger', to: 'route' },
      ...branches.map(({ key }, i) => ({ from: 'route', to: `assign_${i}`, branch: key })),
    ],
  }
}

function dateTemplate(after: boolean): WorkflowTemplate {
  const title = after
    ? {
        id: 'admin.automation.templates.escalateDate',
        defaultMessage: 'Escalate when a date passes',
      }
    : { id: 'admin.automation.templates.remindDate', defaultMessage: 'Remind before a date' }
  const notificationMessage = after ? M.overdue : M.tomorrow
  const graph: WorkflowGraphJson = {
    nodes: [
      { id: 'trigger', type: 'trigger' },
      {
        id: 'notify',
        type: 'action',
        action: {
          type: 'notify_teammates',
          assignee: true,
          message: notificationMessage.defaultMessage,
        },
      },
    ],
    edges: [{ from: 'trigger', to: 'notify' }],
  }
  if (after) {
    graph.nodes.push({
      id: 'priority',
      type: 'action',
      action: { type: 'set_priority', priority: 'high' },
    })
    graph.edges.push({ from: 'notify', to: 'priority' })
  }
  return {
    id: after ? 'escalate-date' : 'remind-date',
    title,
    notificationMessage,
    benefit: after
      ? {
          id: 'admin.automation.templates.escalateThen',
          defaultMessage: 'Notify the assignee and raise the priority',
        }
      : M.notifyAssignee,
    categories: after ? ['follow_up', 'priority'] : ['follow_up'],
    icon: after ? 'flag' : 'deadline',
    preview: {
      when: notificationMessage,
      then: after
        ? {
            id: 'admin.automation.templates.escalateThen',
            defaultMessage: 'Notify the assignee and raise the priority',
          }
        : M.notifyAssignee,
      setup: M.chooseDate,
    },
    payload: {
      name: title.defaultMessage,
      class: 'background',
      triggerType: 'date.reached',
      triggerSettings: { dateDays: after ? 1 : -1 },
      graph,
    },
  }
}

export const WORKFLOW_TEMPLATES: WorkflowTemplate[] = [
  dateTemplate(false),
  dateTemplate(true),
  {
    id: 'route-by-inbound-address',
    title: R.template,
    benefit: R.benefit,
    categories: ['routing'],
    icon: 'inbox',
    searchTerms: {
      id: 'admin.automation.templates.routeByAddress.search',
      defaultMessage:
        'support email mailbox inbound recipient address forwarding team email routing received at',
    },
    preview: {
      when: {
        id: 'admin.automation.templates.routeByAddress.when',
        defaultMessage: 'A new conversation starts by email.',
      },
      then: {
        id: 'admin.automation.templates.routeByAddress.then',
        defaultMessage:
          'Mail sent to the chosen address goes to one team. All other email goes to a fallback team.',
      },
      setup: {
        id: 'admin.automation.templates.routeByAddress.setup',
        defaultMessage: 'Choose a receiving address and a team for each path.',
      },
    },
    payload: {
      name: R.template.defaultMessage,
      class: 'background',
      triggerType: 'conversation.created',
      triggerSettings: { channels: ['email'] },
      graph: assignmentGraph([
        {
          key: 'address_1',
          condition: { field: 'conversation.inbound_address', op: 'eq', value: '' },
        },
      ]),
    },
  },
  {
    id: 'route-by-channel',
    title: M.byChannel,
    benefit: M.channelBenefit,
    categories: ['routing'],
    icon: 'channels',
    preview: {
      when: {
        id: 'admin.automation.templates.routeByChannel.when',
        defaultMessage: 'A customer starts a conversation.',
      },
      then: {
        id: 'admin.automation.templates.routeByChannel.then',
        defaultMessage: 'Check the channel and assign the conversation to the matching team.',
      },
      setup: {
        id: 'admin.automation.templates.routeByChannel.setup',
        defaultMessage:
          'Choose a team for email, one for Messenger and one for all other channels.',
      },
    },
    payload: {
      name: M.byChannel.defaultMessage,
      class: 'background',
      triggerType: 'conversation.created',
      graph: assignmentGraph(
        ['email', 'messenger'].map((channel) => ({
          key: channel,
          condition: { field: 'conversation.channel', op: 'eq', value: channel },
        }))
      ),
    },
  },
  {
    id: 'front-door-triage-bot',
    title: {
      id: 'admin.automation.templates.frontDoorTriageBot.title',
      defaultMessage: 'Offer a menu in chat',
    },
    benefit: {
      id: 'admin.automation.templates.frontDoorTriageBot.benefit',
      defaultMessage: 'Let visitors choose help with a product, a bug, billing or sales.',
    },
    categories: ['messages', 'routing'],
    icon: 'menu',
    searchTerms: {
      id: 'admin.automation.templates.frontDoorTriageBot.search',
      defaultMessage: 'chatbot greeting welcome triage buttons bug report',
    },
    preview: {
      when: {
        id: 'admin.automation.templates.frontDoorTriageBot.when',
        defaultMessage: 'A new Messenger chat starts.',
      },
      then: {
        id: 'admin.automation.templates.frontDoorTriageBot.then',
        defaultMessage: 'Greet the visitor and offer four ways to get help.',
      },
      setup: {
        id: 'admin.automation.templates.frontDoorTriageBot.setup',
        defaultMessage:
          'Choose teams, issue types, fields for replies, service policies and a sales tag.',
      },
    },
    payload: {
      name: 'Offer a menu in chat',
      class: 'customer_facing',
      triggerType: 'conversation.created',
      triggerSettings: { channels: ['messenger'] },
      graph: {
        nodes: [
          { id: 'trigger', type: 'trigger' },
          {
            id: 'welcome_message',
            type: 'message',
            body: body('Hi {first_name|there}! What can we help with today?'),
          },
          {
            id: 'triage_buttons',
            type: 'reply_buttons',
            body: body('Choose the option that fits best:'),
            allowTyping: false,
            options: [
              { key: 'product', label: 'Product question' },
              { key: 'bug', label: 'Report a bug' },
              { key: 'billing', label: 'Billing' },
              { key: 'sales', label: 'Talk to sales' },
            ],
          },
          { id: 'quinn_answer', type: 'let_assistant_answer' },
          {
            id: 'branch_issue_type',
            type: 'branch',
            branches: [
              { key: 'billing_issue', condition: unsetAttr('issue_type') },
              { key: 'bug_issue', condition: unsetAttr('issue_type') },
              OTHERWISE,
            ],
          },
          {
            id: 'assign_billing_from_quinn',
            type: 'action',
            action: { type: 'assign_team', teamId: NEEDS_SETUP_TEAM },
          },
          {
            id: 'assign_bug_from_quinn',
            type: 'action',
            action: { type: 'assign_team', teamId: NEEDS_SETUP_TEAM },
          },
          {
            id: 'assign_other_from_quinn',
            type: 'action',
            action: { type: 'assign_team', teamId: NEEDS_SETUP_TEAM },
          },
          {
            id: 'collect_bug_area',
            type: 'collect_data',
            body: body('Which area is this about?'),
            attributeKey: NEEDS_SETUP_ATTRIBUTE,
            fieldType: 'select',
            options: [],
            required: true,
          },
          { id: 'convert_bug', type: 'action', action: { type: 'convert_to_ticket' } },
          { id: 'bug_ack', type: 'message', body: body("Thanks, we've logged the details.") },
          {
            id: 'set_priority_bug',
            type: 'action',
            action: { type: 'set_priority', priority: 'high' },
          },
          {
            id: 'assign_bug_team',
            type: 'action',
            action: { type: 'assign_team', teamId: NEEDS_SETUP_TEAM },
          },
          {
            id: 'apply_bug_sla',
            type: 'action',
            action: { type: 'apply_sla', policyId: NEEDS_SETUP_POLICY },
          },
          {
            id: 'assign_billing_team',
            type: 'action',
            action: { type: 'assign_team', teamId: NEEDS_SETUP_TEAM },
          },
          {
            id: 'apply_billing_sla',
            type: 'action',
            action: { type: 'apply_sla', policyId: NEEDS_SETUP_POLICY },
          },
          { id: 'show_billing_reply_time', type: 'show_reply_time' },
          {
            id: 'collect_sales_email',
            type: 'collect_data',
            body: body("What's the best email to reach you?"),
            attributeKey: NEEDS_SETUP_ATTRIBUTE,
            fieldType: 'text',
            required: true,
          },
          {
            id: 'add_sales_tag',
            type: 'action',
            action: { type: 'add_tag', tagId: NEEDS_SETUP_TAG },
          },
          {
            id: 'assign_sales_team',
            type: 'action',
            action: { type: 'assign_team', teamId: NEEDS_SETUP_TEAM },
          },
          {
            id: 'sales_ack',
            type: 'message',
            body: body('Thanks. We’ve received your sales enquiry.'),
          },
        ],
        edges: [
          { from: 'trigger', to: 'welcome_message' },
          { from: 'welcome_message', to: 'triage_buttons' },
          { from: 'triage_buttons', to: 'quinn_answer', branch: 'product' },
          { from: 'quinn_answer', to: 'branch_issue_type', branch: 'escalated' },
          { from: 'branch_issue_type', to: 'assign_billing_from_quinn', branch: 'billing_issue' },
          { from: 'branch_issue_type', to: 'assign_bug_from_quinn', branch: 'bug_issue' },
          { from: 'branch_issue_type', to: 'assign_other_from_quinn', branch: 'everything_else' },
          { from: 'triage_buttons', to: 'collect_bug_area', branch: 'bug' },
          { from: 'collect_bug_area', to: 'convert_bug' },
          { from: 'convert_bug', to: 'bug_ack' },
          { from: 'bug_ack', to: 'set_priority_bug' },
          { from: 'set_priority_bug', to: 'assign_bug_team' },
          { from: 'assign_bug_team', to: 'apply_bug_sla' },
          { from: 'triage_buttons', to: 'assign_billing_team', branch: 'billing' },
          { from: 'assign_billing_team', to: 'apply_billing_sla' },
          { from: 'apply_billing_sla', to: 'show_billing_reply_time' },
          { from: 'triage_buttons', to: 'collect_sales_email', branch: 'sales' },
          { from: 'collect_sales_email', to: 'add_sales_tag' },
          { from: 'add_sales_tag', to: 'assign_sales_team' },
          { from: 'assign_sales_team', to: 'sales_ack' },
        ],
      },
    },
  },
  {
    id: 'route-by-issue-type',
    title: {
      id: 'admin.automation.templates.routeByIssueType.title',
      defaultMessage: 'Route by issue type',
    },
    benefit: M.issueBenefit,
    categories: ['routing'],
    icon: 'issues',
    preview: {
      when: {
        id: 'admin.automation.templates.routeByIssueType.when',
        defaultMessage: 'The AI Agent hands a conversation to your team.',
      },
      then: {
        id: 'admin.automation.templates.routeByIssueType.then',
        defaultMessage:
          'Assign each issue type to a team. The second type gets high priority. Other issues go to a fallback team.',
      },
      setup: {
        id: 'admin.automation.templates.routeByIssueType.setup',
        defaultMessage: 'Choose two issue types and a team for each path.',
      },
    },
    payload: {
      name: 'Route by issue type',
      class: 'background',
      triggerType: 'assistant.handed_off',
      graph: {
        nodes: [
          { id: 'trigger', type: 'trigger' },
          {
            id: 'branch_issue_type',
            type: 'branch',
            branches: [
              { key: 'billing', condition: unsetAttr('issue_type') },
              { key: 'bug_report', condition: unsetAttr('issue_type') },
              OTHERWISE,
            ],
          },
          {
            id: 'assign_billing',
            type: 'action',
            action: { type: 'assign_team', teamId: NEEDS_SETUP_TEAM },
          },
          {
            id: 'set_priority_bug',
            type: 'action',
            action: { type: 'set_priority', priority: 'high' },
          },
          {
            id: 'assign_bug',
            type: 'action',
            action: { type: 'assign_team', teamId: NEEDS_SETUP_TEAM },
          },
          {
            id: 'assign_other',
            type: 'action',
            action: { type: 'assign_team', teamId: NEEDS_SETUP_TEAM },
          },
        ],
        edges: [
          { from: 'trigger', to: 'branch_issue_type' },
          { from: 'branch_issue_type', to: 'assign_billing', branch: 'billing' },
          { from: 'branch_issue_type', to: 'set_priority_bug', branch: 'bug_report' },
          { from: 'set_priority_bug', to: 'assign_bug' },
          { from: 'branch_issue_type', to: 'assign_other', branch: 'everything_else' },
        ],
      },
    },
  },
  {
    id: 'after-hours-front-door',
    title: {
      id: 'admin.automation.templates.afterHoursFrontDoor.title',
      defaultMessage: 'Send an away message',
    },
    benefit: {
      id: 'admin.automation.templates.afterHoursFrontDoor.benefit',
      defaultMessage: 'Show when to expect a reply outside office hours.',
    },
    categories: ['messages'],
    icon: 'moon',
    searchTerms: {
      id: 'admin.automation.templates.afterHoursFrontDoor.search',
      defaultMessage: 'offline away out of office auto reply automatic reply after hours closed',
    },
    preview: {
      when: {
        id: 'admin.automation.templates.afterHoursFrontDoor.when',
        defaultMessage: 'A new Messenger chat starts outside office hours.',
      },
      then: {
        id: 'admin.automation.templates.afterHoursFrontDoor.then',
        defaultMessage:
          'Send an away message, show the expected reply time and ask for an email address if it’s missing.',
      },
      setup: {
        id: 'admin.automation.templates.afterHoursFrontDoor.setup',
        defaultMessage:
          'Check your office hours and choose a text field to save the email address.',
      },
    },
    payload: {
      name: 'Send an away message',
      class: 'customer_facing',
      triggerType: 'conversation.created',
      triggerSettings: { channels: ['messenger'] },
      graph: {
        nodes: [
          { id: 'trigger', type: 'trigger' },
          {
            id: 'outside_hours',
            type: 'condition',
            condition: { field: 'office_hours', op: 'eq', value: false },
          },
          {
            id: 'hours_message',
            type: 'message',
            body: body(
              "Thanks for writing in. The team is away right now. We'll pick this up when we're back."
            ),
          },
          { id: 'show_reply_time', type: 'show_reply_time' },
          {
            id: 'missing_email',
            type: 'condition',
            condition: { field: 'person.email', op: 'is_empty' },
          },
          {
            id: 'collect_email',
            type: 'collect_data',
            body: body("What's the best email to reach you?"),
            attributeKey: NEEDS_SETUP_ATTRIBUTE,
            fieldType: 'text',
            required: true,
          },
        ],
        edges: [
          { from: 'trigger', to: 'outside_hours' },
          { from: 'outside_hours', to: 'hours_message' },
          { from: 'hours_message', to: 'show_reply_time' },
          { from: 'show_reply_time', to: 'missing_email' },
          { from: 'missing_email', to: 'collect_email' },
        ],
      },
    },
  },
  {
    id: 'rescue-approaching-breaches',
    title: {
      id: 'admin.automation.templates.rescueApproachingBreaches.title',
      defaultMessage: 'Escalate before a deadline',
    },
    benefit: {
      id: 'admin.automation.templates.rescueApproachingBreaches.benefit',
      defaultMessage: 'Reassign conversations before an SLA deadline.',
    },
    categories: ['priority', 'routing'],
    icon: 'deadline',
    preview: {
      when: {
        id: 'admin.automation.templates.rescueApproachingBreaches.when',
        defaultMessage: 'An SLA deadline is 15 minutes away.',
      },
      then: {
        id: 'admin.automation.templates.rescueApproachingBreaches.then',
        defaultMessage: 'Mark the conversation urgent and move it to the escalation team.',
      },
      setup: {
        id: 'admin.automation.templates.rescueApproachingBreaches.setup',
        defaultMessage: 'Choose the team that will take over.',
      },
    },
    payload: {
      name: 'Escalate before a deadline',
      class: 'background',
      triggerType: 'sla.approaching_breach',
      triggerSettings: { breachLeadMinutes: 15 },
      graph: {
        nodes: [
          { id: 'trigger', type: 'trigger' },
          {
            id: 'set_priority_urgent',
            type: 'action',
            action: { type: 'set_priority', priority: 'urgent' },
          },
          {
            id: 'assign_escalation',
            type: 'action',
            action: { type: 'assign_team', teamId: NEEDS_SETUP_TEAM },
          },
        ],
        edges: [
          { from: 'trigger', to: 'set_priority_urgent' },
          { from: 'set_priority_urgent', to: 'assign_escalation' },
        ],
      },
    },
  },
  {
    id: 'handoff-triage',
    title: {
      id: 'admin.automation.templates.handoffTriage.title',
      defaultMessage: 'Prioritize AI handoffs',
    },
    benefit: {
      id: 'admin.automation.templates.handoffTriage.benefit',
      defaultMessage: 'Flag urgent handoffs by reason or customer sentiment.',
    },
    categories: ['priority'],
    icon: 'flag',
    preview: {
      when: {
        id: 'admin.automation.templates.handoffTriage.when',
        defaultMessage: 'The AI Agent hands a conversation to your team.',
      },
      then: {
        id: 'admin.automation.templates.handoffTriage.then',
        defaultMessage:
          'If the reason matches, mark it urgent and change teams. Otherwise, a matching sentiment raises priority to urgent and applies an SLA.',
      },
      setup: {
        id: 'admin.automation.templates.handoffTriage.setup',
        defaultMessage: 'Choose a handoff reason, a sentiment, a team and an SLA policy.',
      },
    },
    payload: {
      name: 'Prioritize AI handoffs',
      class: 'background',
      triggerType: 'assistant.handed_off',
      graph: {
        nodes: [
          { id: 'trigger', type: 'trigger' },
          {
            id: 'branch_handoff',
            type: 'branch',
            branches: [
              {
                key: 'platform_error',
                condition: unsetAttr('assistant_escalation_reason'),
              },
              { key: 'frustrated', condition: unsetAttr('sentiment') },
              OTHERWISE,
            ],
          },
          {
            id: 'error_priority',
            type: 'action',
            action: { type: 'set_priority', priority: 'urgent' },
          },
          {
            id: 'error_assign',
            type: 'action',
            action: { type: 'assign_team', teamId: NEEDS_SETUP_TEAM },
          },
          {
            id: 'frustrated_priority',
            type: 'action',
            action: { type: 'set_priority', priority: 'urgent' },
          },
          {
            id: 'frustrated_sla',
            type: 'action',
            action: { type: 'apply_sla', policyId: NEEDS_SETUP_POLICY },
          },
        ],
        edges: [
          { from: 'trigger', to: 'branch_handoff' },
          { from: 'branch_handoff', to: 'error_priority', branch: 'platform_error' },
          { from: 'error_priority', to: 'error_assign' },
          { from: 'branch_handoff', to: 'frustrated_priority', branch: 'frustrated' },
          { from: 'frustrated_priority', to: 'frustrated_sla' },
        ],
      },
    },
  },
  {
    id: 'ai-first-support',
    title: {
      id: 'admin.automation.templates.aiFirstSupport.title',
      defaultMessage: 'Let AI answer first',
    },
    benefit: {
      id: 'admin.automation.templates.aiFirstSupport.benefit',
      defaultMessage: 'Pass escalations and low ratings to your team.',
    },
    categories: ['messages', 'routing'],
    icon: 'spark',
    preview: {
      when: {
        id: 'admin.automation.templates.aiFirstSupport.when',
        defaultMessage: 'A new Messenger chat starts.',
      },
      then: {
        id: 'admin.automation.templates.aiFirstSupport.then',
        defaultMessage:
          'Send escalations to a team. If AI resolves the chat, ask for a rating after 10 minutes. Reopen the chat for a teammate if the score is 1 or 2.',
      },
      setup: {
        id: 'admin.automation.templates.aiFirstSupport.setup',
        defaultMessage: 'Choose teams, a sentiment, an SLA policy and a tag for low ratings.',
      },
    },
    payload: {
      name: 'Let AI answer first',
      class: 'customer_facing',
      triggerType: 'conversation.created',
      triggerSettings: { channels: ['messenger'] },
      graph: {
        nodes: [
          { id: 'trigger', type: 'trigger' },
          { id: 'quinn_answer', type: 'let_assistant_answer' },
          { id: 'wait_before_csat', type: 'wait', seconds: 600 },
          {
            id: 'ask_csat',
            type: 'request_csat',
            body: body('How did that go?'),
            allowTypingInterrupt: true,
          },
          {
            id: 'apology_low_1',
            type: 'message',
            body: body('Sorry that didn’t help. We’ll pass this on to the team.'),
          },
          { id: 'reopen_low_1', type: 'action', action: { type: 'reopen' } },
          {
            id: 'assign_low_1',
            type: 'action',
            action: { type: 'assign_team', teamId: NEEDS_SETUP_TEAM },
          },
          { id: 'tag_low_1', type: 'action', action: { type: 'add_tag', tagId: NEEDS_SETUP_TAG } },
          {
            id: 'apology_low_2',
            type: 'message',
            body: body('Sorry that didn’t help. We’ll pass this on to the team.'),
          },
          { id: 'reopen_low_2', type: 'action', action: { type: 'reopen' } },
          {
            id: 'assign_low_2',
            type: 'action',
            action: { type: 'assign_team', teamId: NEEDS_SETUP_TEAM },
          },
          { id: 'tag_low_2', type: 'action', action: { type: 'add_tag', tagId: NEEDS_SETUP_TAG } },
          {
            id: 'thanks_3',
            type: 'message',
            body: body('Glad that helped. Thanks for the rating.'),
          },
          {
            id: 'thanks_4',
            type: 'message',
            body: body('Glad that helped. Thanks for the rating.'),
          },
          {
            id: 'thanks_5',
            type: 'message',
            body: body('Glad that helped. Thanks for the rating.'),
          },
          {
            id: 'branch_sentiment',
            type: 'branch',
            branches: [{ key: 'negative', condition: unsetAttr('sentiment') }, OTHERWISE],
          },
          {
            id: 'set_priority_negative',
            type: 'action',
            action: { type: 'set_priority', priority: 'urgent' },
          },
          {
            id: 'apply_sla_negative',
            type: 'action',
            action: { type: 'apply_sla', policyId: NEEDS_SETUP_POLICY },
          },
          {
            id: 'assign_negative',
            type: 'action',
            action: { type: 'assign_team', teamId: NEEDS_SETUP_TEAM },
          },
          {
            id: 'assign_neutral',
            type: 'action',
            action: { type: 'assign_team', teamId: NEEDS_SETUP_TEAM },
          },
          { id: 'show_reply_time_neutral', type: 'show_reply_time' },
        ],
        edges: [
          { from: 'trigger', to: 'quinn_answer' },
          { from: 'quinn_answer', to: 'wait_before_csat' },
          { from: 'wait_before_csat', to: 'ask_csat' },
          { from: 'ask_csat', to: 'apology_low_1', branch: '1' },
          { from: 'apology_low_1', to: 'reopen_low_1' },
          { from: 'reopen_low_1', to: 'assign_low_1' },
          { from: 'assign_low_1', to: 'tag_low_1' },
          { from: 'ask_csat', to: 'apology_low_2', branch: '2' },
          { from: 'apology_low_2', to: 'reopen_low_2' },
          { from: 'reopen_low_2', to: 'assign_low_2' },
          { from: 'assign_low_2', to: 'tag_low_2' },
          { from: 'ask_csat', to: 'thanks_3', branch: '3' },
          { from: 'ask_csat', to: 'thanks_4', branch: '4' },
          { from: 'ask_csat', to: 'thanks_5', branch: '5' },
          { from: 'quinn_answer', to: 'branch_sentiment', branch: 'escalated' },
          { from: 'branch_sentiment', to: 'set_priority_negative', branch: 'negative' },
          { from: 'set_priority_negative', to: 'apply_sla_negative' },
          { from: 'apply_sla_negative', to: 'assign_negative' },
          { from: 'branch_sentiment', to: 'assign_neutral', branch: 'everything_else' },
          { from: 'assign_neutral', to: 'show_reply_time_neutral' },
        ],
      },
    },
  },
  {
    id: 'vip-concierge-lane',
    title: {
      id: 'admin.automation.templates.vipConciergeLane.title',
      defaultMessage: 'Prioritize VIP customers',
    },
    benefit: {
      id: 'admin.automation.templates.vipConciergeLane.benefit',
      defaultMessage: 'Give chats from a specific company plan high priority.',
    },
    categories: ['messages', 'priority', 'routing'],
    icon: 'star',
    preview: {
      when: {
        id: 'admin.automation.templates.vipConciergeLane.when',
        defaultMessage: 'A new Messenger chat comes from a company whose plan is “enterprise”.',
      },
      then: {
        id: 'admin.automation.templates.vipConciergeLane.then',
        defaultMessage:
          'Set high priority, apply an SLA policy, assign a team and send a welcome message.',
      },
      setup: {
        id: 'admin.automation.templates.vipConciergeLane.setup',
        defaultMessage:
          'Check that the company plan matches your VIP customers. Choose a policy and a team.',
      },
    },
    payload: {
      name: 'Prioritize VIP customers',
      class: 'customer_facing',
      triggerType: 'conversation.created',
      triggerSettings: {
        channels: ['messenger'],
        audience: { field: 'company.attr.plan', op: 'eq', value: 'enterprise' },
      },
      graph: {
        nodes: [
          { id: 'trigger', type: 'trigger' },
          {
            id: 'set_priority_high',
            type: 'action',
            action: { type: 'set_priority', priority: 'high' },
          },
          {
            id: 'apply_vip_sla',
            type: 'action',
            action: { type: 'apply_sla', policyId: NEEDS_SETUP_POLICY },
          },
          {
            id: 'assign_concierge_team',
            type: 'action',
            action: { type: 'assign_team', teamId: NEEDS_SETUP_TEAM },
          },
          {
            id: 'concierge_message',
            type: 'message',
            body: body(
              "Hi {first_name|there}, you've reached our priority line. Thanks for getting in touch."
            ),
          },
        ],
        edges: [
          { from: 'trigger', to: 'set_priority_high' },
          { from: 'set_priority_high', to: 'apply_vip_sla' },
          { from: 'apply_vip_sla', to: 'assign_concierge_team' },
          { from: 'assign_concierge_team', to: 'concierge_message' },
        ],
      },
    },
  },
  {
    id: 'route-by-keywords',
    title: {
      id: 'admin.automation.templates.routeByKeywords.title',
      defaultMessage: 'Route by keywords',
    },
    benefit: M.keywordBenefit,
    categories: ['routing'],
    icon: 'keyword',
    preview: {
      when: {
        id: 'admin.automation.templates.routeByKeywords.when',
        defaultMessage: 'A customer sends a message in a conversation with no team.',
      },
      then: {
        id: 'admin.automation.templates.routeByKeywords.then',
        defaultMessage:
          'Assign messages containing “billing” to one team and all other messages to a fallback team.',
      },
      setup: {
        id: 'admin.automation.templates.routeByKeywords.setup',
        defaultMessage: 'Review the keyword and choose a team for each path.',
      },
    },
    payload: {
      name: 'Route by keywords',
      class: 'background',
      // Only a message event carries the text. Keep an existing team when
      // a customer replies and never route on the teammate's own response.
      triggerType: 'message.created',
      triggerSettings: {
        audience: {
          all: [
            { field: 'message.sender', op: 'eq', value: 'visitor' },
            { field: 'conversation.team', op: 'is_empty' },
          ],
        },
      },
      graph: assignmentGraph([
        { key: 'billing', condition: { field: 'message.body', op: 'contains', value: 'billing' } },
      ]),
    },
  },
  {
    id: 'prioritize-by-ai-urgency',
    title: {
      id: 'admin.automation.templates.prioritizeByAiUrgency.title',
      defaultMessage: 'Escalate urgent conversations',
    },
    benefit: {
      id: 'admin.automation.templates.prioritizeByAiUrgency.benefit',
      defaultMessage: 'Raise priority and apply an SLA when urgency matches.',
    },
    categories: ['priority'],
    icon: 'urgent',
    preview: {
      when: {
        id: 'admin.automation.templates.prioritizeByAiUrgency.when',
        defaultMessage: 'A conversation attribute changes.',
      },
      then: {
        id: 'admin.automation.templates.prioritizeByAiUrgency.then',
        defaultMessage:
          'If the urgency field matches your chosen value, mark the conversation urgent and apply a service policy.',
      },
      setup: {
        id: 'admin.automation.templates.prioritizeByAiUrgency.setup',
        defaultMessage: 'Choose an urgency value and an SLA policy.',
      },
    },
    payload: {
      name: 'Escalate urgent conversations',
      class: 'background',
      triggerType: 'conversation.attribute_changed',
      graph: {
        nodes: [
          { id: 'trigger', type: 'trigger' },
          {
            id: 'is_urgent',
            type: 'condition',
            condition: unsetAttr('urgency'),
          },
          {
            id: 'set_priority_urgent',
            type: 'action',
            action: { type: 'set_priority', priority: 'urgent' },
          },
          {
            id: 'apply_urgent_sla',
            type: 'action',
            action: { type: 'apply_sla', policyId: NEEDS_SETUP_POLICY },
          },
        ],
        edges: [
          { from: 'trigger', to: 'is_urgent' },
          { from: 'is_urgent', to: 'set_priority_urgent' },
          { from: 'set_priority_urgent', to: 'apply_urgent_sla' },
        ],
      },
    },
  },
  {
    id: 'auto-close-idle',
    title: {
      id: 'admin.automation.templates.autoCloseIdle.title',
      defaultMessage: 'Auto-close quiet conversations',
    },
    benefit: {
      id: 'admin.automation.templates.autoCloseIdle.benefit',
      defaultMessage: 'Follow up with a reminder and close if nobody replies.',
    },
    categories: ['messages', 'follow_up'],
    icon: 'idle',
    searchTerms: {
      id: 'admin.automation.templates.autoCloseIdle.search',
      defaultMessage: 'silent inactive idle no response no reply reminder follow up',
    },
    preview: {
      when: {
        id: 'admin.automation.templates.autoCloseIdle.when',
        defaultMessage: 'A customer hasn’t replied for 3 days.',
      },
      then: {
        id: 'admin.automation.templates.autoCloseIdle.then',
        defaultMessage:
          'Send a reminder. If nobody replies for another 2 days, close the conversation.',
      },
    },
    payload: {
      name: 'Auto-close quiet conversations',
      class: 'background',
      triggerType: 'conversation.customer_unresponsive',
      triggerSettings: { inactivityMinutes: 3 * 24 * 60 },
      graph: {
        nodes: [
          { id: 'trigger', type: 'trigger' },
          {
            id: 'nudge_message',
            type: 'message',
            body: body('Do you still need help? Just reply here.'),
          },
          { id: 'wait_2_days', type: 'wait', seconds: 172_800 },
          {
            id: 'close_conversation',
            type: 'action',
            action: { type: 'close', lifecycle: 'auto_closed' },
          },
        ],
        edges: [
          { from: 'trigger', to: 'nudge_message' },
          { from: 'nudge_message', to: 'wait_2_days' },
          { from: 'wait_2_days', to: 'close_conversation' },
        ],
      },
    },
  },
  {
    id: 'post-resolution-follow-up',
    title: {
      id: 'admin.automation.templates.postResolutionFollowUp.title',
      defaultMessage: 'Ask for a rating',
    },
    benefit: {
      id: 'admin.automation.templates.postResolutionFollowUp.benefit',
      defaultMessage: 'Ask how support went after a conversation closes.',
    },
    categories: ['messages', 'follow_up'],
    icon: 'rating',
    searchTerms: {
      id: 'admin.automation.templates.postResolutionFollowUp.search',
      defaultMessage: 'customer satisfaction survey feedback score review',
    },
    preview: {
      when: {
        id: 'admin.automation.templates.postResolutionFollowUp.when',
        defaultMessage: 'A conversation closes.',
      },
      then: {
        id: 'admin.automation.templates.postResolutionFollowUp.then',
        defaultMessage:
          'Wait 2 minutes, then ask the customer for a rating if they haven’t already given one.',
      },
    },
    payload: {
      name: 'Ask for a rating',
      class: 'customer_facing',
      triggerType: 'conversation.status_changed',
      graph: {
        nodes: [
          { id: 'trigger', type: 'trigger' },
          {
            id: 'is_closed',
            type: 'condition',
            condition: { field: 'conversation.status', op: 'eq', value: 'closed' },
          },
          { id: 'wait_2m', type: 'wait', seconds: 120 },
          {
            id: 'ask_csat',
            type: 'request_csat',
            body: body('How did we do?'),
            allowTypingInterrupt: true,
          },
        ],
        edges: [
          { from: 'trigger', to: 'is_closed' },
          { from: 'is_closed', to: 'wait_2m' },
          { from: 'wait_2m', to: 'ask_csat' },
        ],
      },
    },
  },
  {
    id: 'close-the-loop-ticket',
    title: {
      id: 'admin.automation.templates.closeTheLoopTicket.title',
      defaultMessage: 'Notify when a ticket closes',
    },
    benefit: {
      id: 'admin.automation.templates.closeTheLoopTicket.benefit',
      defaultMessage: 'Message the customer and close the linked conversation.',
    },
    categories: ['messages', 'follow_up'],
    icon: 'ticket',
    preview: {
      when: {
        id: 'admin.automation.templates.closeTheLoopTicket.when',
        defaultMessage: 'A linked ticket moves to a closed status.',
      },
      then: {
        id: 'admin.automation.templates.closeTheLoopTicket.then',
        defaultMessage:
          'Notify the customer and close the conversation, even if the ticket was closed without a fix.',
      },
    },
    payload: {
      name: 'Notify when a ticket closes',
      class: 'background',
      triggerType: 'ticket.status_changed',
      triggerSettings: { ticketStatusCategory: 'closed' },
      graph: {
        nodes: [
          { id: 'trigger', type: 'trigger' },
          {
            id: 'shipped_message',
            type: 'message',
            body: body('Your ticket is now closed. If you still need help, reply here.'),
          },
          { id: 'close_conversation', type: 'action', action: { type: 'close' } },
        ],
        edges: [
          { from: 'trigger', to: 'shipped_message' },
          { from: 'shipped_message', to: 'close_conversation' },
        ],
      },
    },
  },
]

export function workflowTemplatesByCategory(
  category: WorkflowTemplateCategory
): WorkflowTemplate[] {
  return WORKFLOW_TEMPLATES.filter((t) => t.categories.includes(category))
}

const ACTION_REF_KEYS = ['teamId', 'policyId', 'tagId', 'statusId', 'ticketTypeId'] as const

/** Fail if a template action points at a workspace row with a bare literal. */
export function assertTemplateRefsAreSentinels(template: WorkflowTemplate): string[] {
  const bad: string[] = []
  for (const node of template.payload.graph.nodes) {
    if (node.type === 'action') {
      const action = node.action as GraphAction & Record<string, unknown>
      for (const key of ACTION_REF_KEYS) {
        const value = action[key]
        if (typeof value === 'string' && value.length > 0 && !isNeedsSetupRef(value)) {
          bad.push(`${node.id}.${key}=${value}`)
        }
      }
    }
    if (
      (node.type === 'collect_data' || node.type === 'collect_reply') &&
      typeof node.attributeKey === 'string' &&
      node.attributeKey.length > 0 &&
      !isNeedsSetupRef(node.attributeKey)
    ) {
      bad.push(`${node.id}.attributeKey=${node.attributeKey}`)
    }
  }
  return bad
}

/** Keep the gallery compact without hiding the vocabulary inside a workflow.
 * Match whole phrases first so “received at” finds address routing, not the
 * unrelated trigger “Message received” followed by "at" in a different word. */
export function findWorkflowTemplates(
  intl: IntlShape,
  category: WorkflowTemplateCategory | 'all',
  search: string
) {
  const templates = category === 'all' ? WORKFLOW_TEMPLATES : workflowTemplatesByCategory(category)
  const normalize = (s: string) =>
    s
      .toLocaleLowerCase(intl.locale)
      .replace(/[-\s]+/g, ' ')
      .trim()
  const query = normalize(search)
  if (!query) return templates
  const t = intl.formatMessage
  const results = templates.map((template) => {
    const { preview, searchTerms, payload } = template
    const labels = [
      t(template.title),
      t(template.benefit),
      t(preview.when),
      t(preview.then),
      preview.setup && t(preview.setup),
      triggerText(intl, payload.triggerType),
      searchTerms && t(searchTerms),
      template.id,
      template.id === 'route-by-inbound-address' && t(R.received),
      ...payload.graph.nodes.flatMap((node) => {
        if (node.type === 'reply_buttons') return node.options.map((option) => option.label)
        if (node.type === 'request_csat') return ['CSAT']
        return []
      }),
    ]
    const text = normalize(labels.filter(Boolean).join(' '))
    return { template, text }
  })
  const phrase = results.filter(({ text }) => text.includes(query))
  const matches = phrase.length
    ? phrase
    : results.filter(({ text }) => query.split(' ').every((word) => text.includes(word)))
  return matches.map(({ template }) => template)
}

// An AI handoff can be the trigger as well as a step inside a template.
export function usesAiAgent(template: WorkflowTemplate): boolean {
  return (
    template.payload.triggerType === 'assistant.handed_off' ||
    template.payload.graph.nodes.some((node) => node.type === 'let_assistant_answer')
  )
}
