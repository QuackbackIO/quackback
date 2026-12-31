/** The own-tickets list query key (shared with the Home recent-tickets card). */
export function widgetMyTicketsKey(sessionVersion: number) {
  return ['widget', 'myTickets', sessionVersion] as const
}
