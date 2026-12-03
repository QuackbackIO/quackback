/**
 * What the preview launcher shows for each moment: generic sample data, one
 * card at a time, and an unread count that never comes from the admin's own
 * read state.
 */
import { createIntl } from 'react-intl'
import { describe, expect, it } from 'vitest'
import { buildPreviewScene } from '../preview-scene'

const intl = createIntl({ locale: 'en', defaultLocale: 'en' })
const now = new Date('2026-11-28T12:00:00.000Z')

function scene(overrides: Partial<Parameters<typeof buildPreviewScene>[1]> = {}) {
  return buildPreviewScene(intl, {
    moment: 'greeting',
    greeting: 'Need a hand?',
    replyAlerts: 'preview',
    updates: 'card',
    teamName: 'Acme',
    now,
    ...overrides,
  })
}

describe('buildPreviewScene', () => {
  it('shows the greeting alone, with nothing unread', () => {
    expect(scene()).toEqual({
      greeting: 'Need a hand?',
      reply: null,
      whatsNew: null,
      unread: 0,
      unreadUpdates: 0,
    })
  })

  it('shows a sample reply card in the chosen style, with one unread reply', () => {
    const preview = scene({ moment: 'reply' })
    expect(preview.greeting).toBe('')
    expect(preview.whatsNew).toBeNull()
    expect(preview.unread).toBe(1)
    expect(preview.unreadUpdates).toBe(0)
    expect(preview.reply?.card).toBe(true)
    expect(preview.reply?.full).toBe(false)
    expect(preview.reply?.strings.header).toBe('Alex from Acme')
    expect(preview.reply?.messages).toHaveLength(1)

    expect(scene({ moment: 'reply', replyAlerts: 'full' }).reply?.full).toBe(true)
  })

  it('shows only the number for a badge only reply', () => {
    const preview = scene({ moment: 'reply', replyAlerts: 'badge' })
    expect(preview.reply).toBeNull()
    expect(preview.unread).toBe(1)
  })

  it("shows a sample What's new card dated today for Card", () => {
    const preview = scene({ moment: 'update', updates: 'card' })
    expect(preview.reply).toBeNull()
    expect(preview.greeting).toBe('')
    expect(preview.whatsNew).toMatchObject({
      count: 2,
      entry: {
        title: 'Your next update',
        excerpt: 'Your newest published update shows here, cut to two lines of its text.',
        date: 'Nov 28, 2026',
      },
      strings: { pill: '2 new updates', action: "See what's new" },
    })
    expect(preview).toMatchObject({ unread: 2, unreadUpdates: 2 })
  })

  it('shows the dot alone for Dot', () => {
    expect(scene({ moment: 'update', updates: 'dot' })).toEqual({
      greeting: '',
      reply: null,
      whatsNew: null,
      unread: 2,
      unreadUpdates: 2,
    })
  })
})
