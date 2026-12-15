import { describe, it, expect } from 'vitest'
import { eventArea, channelUpdate } from '../event-areas'
describe('product area routing', () => {
  it('keeps post status changes in Feedback and team alerts in Status', () => {
    expect(
      [
        'post.status_changed',
        'comment.created',
        'conversation.created',
        'message.created',
        'status.monitor_down',
        'status.incident_created',
        'changelog.published',
      ].map(eventArea)
    ).toEqual(['feedback', 'feedback', 'support', 'support', 'status', 'status', 'changelog'])
  })
  it('keeps all channel choices and board filters when editing a single area', () => {
    const channel = {
      channelId: 'c',
      boardIds: ['a', 'b'],
      events: [
        { eventType: 'post.created', enabled: true },
        { eventType: 'message.created', enabled: false },
        { eventType: 'status.monitor_down', enabled: true },
      ],
    }
    expect(channelUpdate(channel, 'post.created', true)).toEqual(channel)
    expect(channelUpdate(channel, 'message.created', true)).toEqual({
      ...channel,
      events: channel.events.map((row) => ({ ...row, enabled: true })),
    })
    expect(channelUpdate(channel, 'comment.created', true).events).toEqual([
      ...channel.events,
      { eventType: 'comment.created', enabled: true },
    ])
    expect(channel.events[1].enabled).toBe(false)
  })
})
