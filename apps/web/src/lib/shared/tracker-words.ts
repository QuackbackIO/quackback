export const TRACKER_NOUNS = {
  github: 'issue',
  gitlab: 'issue',
  linear: 'issue',
  jira: 'issue',
  azure_devops: 'workItem',
  asana: 'task',
  clickup: 'task',
  shortcut: 'story',
  trello: 'card',
  monday: 'item',
  notion: 'page',
} as const
export type TrackerNoun = (typeof TRACKER_NOUNS)[keyof typeof TRACKER_NOUNS]
export function trackerNoun(type: string): TrackerNoun {
  return Object.hasOwn(TRACKER_NOUNS, type)
    ? TRACKER_NOUNS[type as keyof typeof TRACKER_NOUNS]
    : 'item'
}
export function linkedNoun(types: string[]): TrackerNoun {
  const kinds = new Set(types.map(trackerNoun))
  return kinds.size === 1 ? [...kinds][0] : 'item'
}
/** Provider vocabulary for label filters and their event descriptions. */
export function trackerLabel(type: string) {
  return type === 'azure_devops'
    ? ({ noun: 'tag', past: 'tagged' } as const)
    : ({ noun: 'label', past: 'labelled' } as const)
}
