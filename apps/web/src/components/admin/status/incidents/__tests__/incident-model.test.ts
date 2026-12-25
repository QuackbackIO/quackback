import { createIntl } from 'react-intl'
import { activityLabel } from '../incident-labels'
import { describe, expect, it } from 'vitest'
import {
  canPostAsPast,
  downtimeActivity,
  historySections,
  nextOccurrence,
  notPostedOutcome,
  reportTimeline,
  snoozeAllowed,
  snoozeChoices,
  suggestSnooze,
} from '../incident-model'

/** A local time today. */
function at(h: number, m: number, s = 0): number {
  const d = new Date(2026, 11, 2, h, m, s, 0)
  return d.getTime()
}
const hm = (d: Date) => `${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`

describe('Snooze suggestion', () => {
  it('is about 30 minutes ahead, rounded to the nearest quarter hour', () => {
    expect(hm(suggestSnooze(at(9, 46)))).toBe('10:15')
    expect(hm(suggestSnooze(at(9, 50)))).toBe('10:15')
    expect(hm(suggestSnooze(at(9, 53)))).toBe('10:30')
    expect(hm(suggestSnooze(at(10, 0)))).toBe('10:30')
    expect(hm(suggestSnooze(at(23, 50)))).toBe('0:15')
  })

  it('is always more than 20 minutes ahead', () => {
    for (let m = 0; m < 60; m++) {
      const now = at(9, m, 30)
      expect(suggestSnooze(now).getTime() - now).toBeGreaterThan(20 * 60_000)
    }
  })

  it('offers about 30 minutes, 1, 2 and 4 hours ahead, all different', () => {
    expect(snoozeChoices(at(9, 46)).map(hm)).toEqual(['10:15', '10:45', '11:45', '13:45'])
  })

  it('reads a typed time as its next occurrence, tomorrow once passed', () => {
    const now = at(9, 46)
    expect(hm(nextOccurrence('10:30', now)!)).toBe('10:30')
    const early = nextOccurrence('08:00', now)!
    expect(early.getDate()).toBe(3)
    expect(nextOccurrence('25:00', now)).toBeNull()
    expect(nextOccurrence('soon', now)).toBeNull()
  })

  it('allows a time after now and within 7 days', () => {
    const now = at(9, 46)
    expect(snoozeAllowed(new Date(now + 60_000), now)).toBe(true)
    expect(snoozeAllowed(new Date(now), now)).toBe(false)
    expect(snoozeAllowed(new Date(now + 8 * 86_400_000), now)).toBe(false)
  })
})

describe('outcomes', () => {
  it('names how a Not posted incident ended', () => {
    const base = { endedAt: '2026-12-02T09:00:00Z', endReason: 'recovered' as const }
    expect(notPostedOutcome({ ...base, state: 'not_posted' })).toBe('recovered')
    expect(notPostedOutcome({ ...base, state: 'dismissed' })).toBe('dismissed')
    expect(notPostedOutcome({ ...base, state: 'not_posted', endReason: 'check_changed' })).toBe(
      'check_changed'
    )
    expect(notPostedOutcome({ state: 'not_posted', endedAt: null, endReason: null })).toBe(
      'ongoing'
    )
  })

  it('offers Post as past incident only for a recovered, undismissed one', () => {
    const ended = { endedAt: '2026-12-02T09:00:00Z', monitorDeleted: false }
    expect(canPostAsPast({ ...ended, state: 'not_posted' })).toBe(true)
    expect(canPostAsPast({ ...ended, state: 'dismissed' })).toBe(false)
    expect(canPostAsPast({ ...ended, state: 'not_posted', endedAt: null })).toBe(false)
    expect(canPostAsPast({ ...ended, state: 'not_posted', monitorDeleted: true })).toBe(false)
  })
})

const iso = (h: number, m: number) => new Date(at(h, m)).toISOString()

function downtime(over: Record<string, unknown> = {}) {
  return {
    id: 'status_downtime_1',
    componentId: 'status_component_1',
    monitorName: 'Checkout API health',
    publicName: 'Checkout API',
    monitorDeleted: false,
    state: 'not_posted' as 'not_posted' | 'posted' | 'dismissed',
    startedAt: iso(9, 41),
    confirmedAt: iso(9, 42),
    endedAt: null as string | null,
    endReason: null as 'recovered' | null,
    rootCause: 'HTTP 503',
    postAt: iso(9, 51),
    postBlockedReason: null as 'never_up' | 'not_checked' | null,
    snoozedUntil: null as string | null,
    snoozedByName: null as string | null,
    dismissedAt: null as string | null,
    dismissedByName: null as string | null,
    incidentId: null,
    postedAt: null as string | null,
    postedByName: null as string | null,
    autoPosted: false,
    checkType: 'http',
    sample: null,
    ...over,
  }
}

describe('activity', () => {
  it('reads went Down, confirmed, snoozed, then when it will post', () => {
    const entries = downtimeActivity(
      downtime({ snoozedUntil: iso(10, 15), snoozedByName: 'Marco', postAt: iso(10, 15) })
    )
    expect(entries.map((e) => e.kind)).toEqual(['went_down', 'confirmed', 'snoozed', 'will_post'])
  })

  it('says no post is coming for one that waits for a person, but does for a retried hold', () => {
    expect(
      downtimeActivity(downtime({ postBlockedReason: 'never_up' })).map((e) => e.kind)
    ).toEqual(['went_down', 'confirmed'])
    expect(
      downtimeActivity(downtime({ postBlockedReason: 'not_checked' })).map((e) => e.kind)
    ).toEqual(['went_down', 'confirmed', 'will_post'])
  })

  it('reads an auto-posted one that recovered, in time order, with no deadline', () => {
    const entries = downtimeActivity(
      downtime({
        state: 'posted',
        postedAt: iso(9, 51),
        autoPosted: true,
        endedAt: iso(10, 4),
        endReason: 'recovered',
      })
    )
    expect(entries.map((e) => e.kind)).toEqual(['went_down', 'confirmed', 'posted', 'ended'])
  })

  it('places each alert sent in time order', () => {
    const entries = downtimeActivity(
      downtime({
        alerts: [
          { at: iso(9, 42), alert: 'down', via: 'team', count: 3 },
          { at: iso(9, 43), alert: 'down', via: 'slack', count: 1 },
        ],
      })
    )
    expect(entries.map((e) => e.kind)).toEqual([
      'went_down',
      'confirmed',
      'alert',
      'alert',
      'will_post',
    ])
    expect(entries[3]).toMatchObject({ alert: 'down', via: 'slack' })
    const intl = createIntl({ locale: 'en', onError: () => {} })
    const format = (() => '') as never
    expect(activityLabel(intl, format, entries[2])).toBe('Down alert sent to 3 teammates')
    expect(activityLabel(intl, format, entries[3])).toBe('Down alert posted to Slack')
  })

  it('mixes public updates with internal events, newest first, the update above at the same moment', () => {
    const d = downtime({ state: 'posted', postedAt: iso(9, 51), autoPosted: true })
    const timeline = reportTimeline(
      {
        updates: [
          {
            id: 'u1',
            status: 'investigating',
            body: 'Looking',
            createdBy: null,
            notifiedAt: iso(9, 51),
            createdAt: iso(9, 51),
          },
          {
            id: 'u2',
            status: 'resolved',
            body: 'Fixed',
            createdBy: 'principal_1',
            notifiedAt: null,
            createdAt: iso(10, 6),
          },
        ] as never,
        backfilled: false,
        notifySubscribers: true,
        notifiedAt: iso(9, 51),
        notifiedRecipientCount: null,
      },
      [d] as never,
      { principal_1: 'Dana' }
    )
    expect(
      timeline.map((e) => (e.type === 'public' ? `public:${e.status}` : e.entry.kind))
    ).toEqual(['public:resolved', 'public:investigating', 'posted', 'confirmed', 'went_down'])
    const [last, first] = timeline.filter((e) => e.type === 'public')
    expect(first).toMatchObject({ auto: true, email: 'published' })
    expect(last).toMatchObject({ auto: false, authorName: 'Dana', email: null })
  })

  it('reads the first linked conversation and the replies to them as internal lines', () => {
    const d = downtime({ state: 'posted', postedAt: iso(9, 51), autoPosted: true })
    const timeline = reportTimeline(
      {
        updates: [
          {
            id: 'u2',
            status: 'resolved',
            body: 'Fixed',
            createdBy: null,
            notifiedAt: null,
            createdAt: iso(10, 6),
          },
        ] as never,
        backfilled: false,
        notifySubscribers: true,
        notifiedAt: iso(9, 51),
        notifiedRecipientCount: null,
      },
      [d] as never,
      {},
      { firstLinkedAt: iso(9, 55), repliedCount: 3, firstRepliedAt: iso(10, 6) }
    )
    expect(
      timeline.map((e) => (e.type === 'public' ? `public:${e.status}` : e.entry.kind))
    ).toEqual(['public:resolved', 'replied', 'linked', 'posted', 'confirmed', 'went_down'])
    const intl = createIntl({ locale: 'en', onError: () => {} })
    const format = (() => '') as never
    const lines = timeline.flatMap((e) =>
      e.type === 'internal' ? [activityLabel(intl, format, e.entry)] : []
    )
    expect(lines).toContain('First conversation linked from the inbox')
    expect(lines).toContain('Replied to 3 linked conversations')
    // No links, no lines.
    expect(downtimeActivity(d, null).map((e) => e.kind)).not.toContain('linked')
  })
})

describe('Timeline email lines', () => {
  const updates = [
    {
      id: 'u1',
      status: 'investigating',
      body: 'a',
      createdBy: null,
      notifiedAt: iso(9, 0),
      createdAt: iso(9, 0),
    },
    {
      id: 'u2',
      status: 'identified',
      body: 'b',
      createdBy: null,
      notifiedAt: iso(9, 30),
      createdAt: iso(9, 30),
    },
    {
      id: 'u3',
      status: 'monitoring',
      body: 'c',
      createdBy: null,
      notifiedAt: null,
      createdAt: iso(10, 0),
    },
  ]
  const emails = (incident: Record<string, unknown>) =>
    reportTimeline({ updates, ...incident } as never, [], {}).map((e) =>
      e.type === 'public' ? e.email : 'internal'
    )

  it('says a publish with "Email subscribers" off was not emailed, though it is stamped', () => {
    expect(emails({ backfilled: false, notifySubscribers: false, notifiedAt: iso(9, 0) })).toEqual([
      null,
      'emailed',
      'published_not_emailed',
    ])
  })

  it('says a publish with the email on was published, and a backfilled one never emailed', () => {
    expect(emails({ backfilled: false, notifySubscribers: true, notifiedAt: iso(9, 0) })).toEqual([
      null,
      'emailed',
      'published',
    ])
    expect(emails({ backfilled: true, notifySubscribers: false, notifiedAt: null })).toEqual([
      null,
      'emailed',
      'backfilled',
    ])
  })
  it('carries the number each send recorded: the publish row the incident’s, an update its own', () => {
    const recipients = reportTimeline(
      {
        updates: updates.map((u, i) => ({
          ...u,
          notifiedRecipientCount: [99, 4, null][i] ?? null,
        })),
        backfilled: false,
        notifySubscribers: true,
        notifiedAt: iso(9, 0),
        notifiedRecipientCount: 7,
      } as never,
      [],
      {}
    ).map((e) => (e.type === 'public' ? e.recipients : 'internal'))
    expect(recipients).toEqual([null, 4, 7])
  })

  it('reads a monitor incident posted after recovery as emailed with its one update, the Resolved one', () => {
    // Published quietly; its only update, the resolution, was the email.
    const timeline = reportTimeline(
      {
        updates: [
          {
            id: 'r',
            status: 'resolved',
            body: 'Recovered.',
            createdBy: null,
            notifiedAt: iso(10, 0),
            notifiedRecipientCount: 3,
            createdAt: iso(10, 0),
          },
        ],
        backfilled: false,
        notifySubscribers: false,
        notifiedAt: iso(10, 0),
        notifiedRecipientCount: null,
      } as never,
      [],
      {}
    ).map((e) => (e.type === 'public' ? [e.email, e.recipients] : 'internal'))
    expect(timeline).toEqual([['emailed', 3]])
  })
})

describe('History sections', () => {
  const now = at(12, 0)
  const notPosted = (id: string, hoursAgo: number) => ({
    type: 'downtime' as const,
    sortAt: new Date(now - hoursAgo * 3_600_000).toISOString(),
    downtime: { ...downtime({ id }), monitorName: id } as never,
  })
  const posted = (id: string, hoursAgo: number) => ({
    type: 'incident' as const,
    sortAt: new Date(now - hoursAgo * 3_600_000).toISOString(),
    incident: { id } as never,
  })

  it('splits the last 7 days from earlier and folds Not posted rows beyond three', () => {
    const items = [
      notPosted('a', 1),
      notPosted('b', 2),
      posted('p', 3),
      notPosted('c', 4),
      notPosted('d', 5),
      notPosted('e', 6),
      posted('old', 24 * 10),
    ]
    const sections = historySections(items, now, { fold: true, expanded: new Set() })
    expect(sections.map((s) => s.key)).toEqual(['recent', 'earlier'])
    const recent = sections[0].rows
    expect(recent.map((r) => (r.type === 'fold' ? `fold:${r.hidden.length}` : 'row'))).toEqual([
      'row',
      'row',
      'row',
      'row',
      'fold:2',
    ])

    const open = historySections(items, now, { fold: true, expanded: new Set(['recent']) })
    expect(open[0].rows.every((r) => r.type === 'item')).toBe(true)
    const unfolded = historySections(items, now, { fold: false, expanded: new Set() })
    expect(unfolded[0].rows).toHaveLength(6)
  })
})
