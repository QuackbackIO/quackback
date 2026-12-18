/**
 * Settings > Macros: the words for a macro's scope, the actions it can bundle
 * and their choices, in the teammate's language.
 */
import { defineMessages } from 'react-intl'
import type { MacroAction, MacroScope } from '@/lib/shared/db-types'

export const SCOPE_LABELS = defineMessages({
  support: { id: 'admin.settings.macros.scope.support', defaultMessage: 'Support' },
  feedback: { id: 'admin.settings.macros.scope.feedback', defaultMessage: 'Feedback' },
  both: { id: 'admin.settings.macros.scope.both', defaultMessage: 'Both' },
}) satisfies Record<MacroScope, unknown>

export const PRIORITIES = ['none', 'low', 'medium', 'high', 'urgent'] as const

export const PRIORITY_LABELS = defineMessages({
  none: { id: 'admin.settings.macros.priority.none', defaultMessage: 'None' },
  low: { id: 'admin.settings.macros.priority.low', defaultMessage: 'Low' },
  medium: { id: 'admin.settings.macros.priority.medium', defaultMessage: 'Medium' },
  high: { id: 'admin.settings.macros.priority.high', defaultMessage: 'High' },
  urgent: { id: 'admin.settings.macros.priority.urgent', defaultMessage: 'Urgent' },
}) satisfies Record<(typeof PRIORITIES)[number], unknown>

export const SNOOZE_PRESETS = ['until_reply', 'tomorrow', 'next_week'] as const

export const SNOOZE_LABELS = defineMessages({
  until_reply: {
    id: 'admin.settings.macros.snooze.untilReply',
    defaultMessage: 'Until they reply',
  },
  tomorrow: { id: 'admin.settings.macros.snooze.tomorrow', defaultMessage: 'Until tomorrow' },
  next_week: { id: 'admin.settings.macros.snooze.nextWeek', defaultMessage: 'Until next week' },
}) satisfies Record<(typeof SNOOZE_PRESETS)[number], unknown>

/** Action shapes offered in the builder (the ones a service actually applies). */
export const ACTION_TYPES = [
  'assign_agent',
  'assign_team',
  'add_tag',
  'set_priority',
  'snooze',
  'close',
  'set_attribute',
] as const

export type OfferedActionType = (typeof ACTION_TYPES)[number]

export const ACTION_LABELS = defineMessages({
  assign_agent: {
    id: 'admin.settings.macros.action.assignAgent',
    defaultMessage: 'Assign to agent',
  },
  assign_team: { id: 'admin.settings.macros.action.assignTeam', defaultMessage: 'Assign to team' },
  add_tag: { id: 'admin.settings.macros.action.addTag', defaultMessage: 'Add tag' },
  set_priority: { id: 'admin.settings.macros.action.setPriority', defaultMessage: 'Set priority' },
  snooze: { id: 'admin.settings.macros.action.snooze', defaultMessage: 'Snooze' },
  close: { id: 'admin.settings.macros.action.close', defaultMessage: 'Close conversation' },
  set_attribute: {
    id: 'admin.settings.macros.action.setAttribute',
    defaultMessage: 'Set attribute',
  },
}) satisfies Record<OfferedActionType, unknown>

/** A fresh action of the given type with sensible defaults. */
export function defaultAction(type: OfferedActionType): MacroAction {
  switch (type) {
    case 'assign_agent':
      return { type: 'assign_agent', principalId: '' }
    case 'assign_team':
      return { type: 'assign_team', teamId: '' }
    case 'add_tag':
      return { type: 'add_tag', tagId: '' }
    case 'set_priority':
      return { type: 'set_priority', priority: 'medium' }
    case 'snooze':
      return { type: 'snooze', preset: 'until_reply' }
    case 'close':
      return { type: 'close' }
    case 'set_attribute':
      return { type: 'set_attribute', key: '', value: null }
  }
}
