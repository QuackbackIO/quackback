import type { EventType } from '@/lib/server/events/types'

// Manual starts must record the same conversation events that can
// resume an AI wait. Only a change to Closed can do so for status events.
export const ASSISTANT_WAIT_EVENTS = [
  'conversation.status_changed',
  'assistant.handed_off',
  'assistant.resolved',
] as const satisfies readonly EventType[]

export type AssistantWaitEvent = (typeof ASSISTANT_WAIT_EVENTS)[number]

export function isAssistantWaitEvent(type: EventType): type is AssistantWaitEvent {
  return ASSISTANT_WAIT_EVENTS.some((candidate) => candidate === type)
}
