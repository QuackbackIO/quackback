/**
 * The unattended post guard as a table: with every check passing a post goes
 * out with its email, and each check failing on its own holds it back with
 * its own reason. The cap posts without the email instead of holding back.
 */
import { describe, expect, it } from 'vitest'
import {
  LASTING_BLOCK_REASONS,
  checkPostPreconditions,
  evaluatePostGuard,
  type PostGuardFacts,
} from '../status.monitor-guard'

const UP_ONCE = new Date('2026-12-01T09:00:00Z')

function passing(): PostGuardFacts {
  return {
    monitor: {
      checkType: 'http',
      pausedAt: null,
      deletedAt: null,
      hidden: false,
      verifiable: true,
      configRevision: 3,
      firstUpAt: UP_ONCE,
    },
    downtime: { configRevision: 3, confirmingSources: ['loc_a', 'loc_b'] },
    sourcesAvailable: { loc_a: true, loc_b: true, loc_c: false },
    inMaintenance: false,
    freshCheck: 'down',
    autoEmailsToday: 4,
    emailCap: 10,
  }
}

type Tweak = (f: PostGuardFacts) => void
const monitor = (f: PostGuardFacts) => f.monitor!

describe('evaluatePostGuard', () => {
  it('posts with the email when every check passes', () => {
    expect(evaluatePostGuard(passing())).toEqual({ ok: true, email: true })
  })

  it.each<[string, Tweak, string]>([
    ['the monitor is gone', (f) => (f.monitor = null), 'deleted'],
    ['the monitor is deleted', (f) => (monitor(f).deletedAt = new Date()), 'deleted'],
    ['the monitor is paused', (f) => (monitor(f).pausedAt = new Date()), 'paused'],
    ['the monitor is manual now', (f) => (monitor(f).checkType = 'manual'), 'not_monitored'],
    ['the check changed since the Down', (f) => (monitor(f).configRevision = 4), 'config_changed'],
    ['the monitor is hidden', (f) => (monitor(f).hidden = true), 'hidden'],
    ['maintenance on the monitor is running', (f) => (f.inMaintenance = true), 'maintenance'],
    ['the check type has no fresh check', (f) => (monitor(f).verifiable = false), 'not_verifiable'],
    ['the monitor was never Up (First Up guard)', (f) => (monitor(f).firstUpAt = null), 'never_up'],
    [
      'a confirming source is unavailable',
      (f) => (f.sourcesAvailable = { loc_a: true, loc_b: false }),
      'source_unavailable',
    ],
    [
      'a confirming source is missing from the registry',
      (f) => (f.sourcesAvailable = { loc_a: true }),
      'source_unavailable',
    ],
    [
      'no source confirmed the Down',
      (f) => (f.downtime = { ...f.downtime, confirmingSources: [] }),
      'source_unavailable',
    ],
    ['the fresh check passes', (f) => (f.freshCheck = 'up'), 'check_passed'],
    ['the fresh check could not run', (f) => (f.freshCheck = 'not_checked'), 'not_checked'],
    ['the fresh check never ran', (f) => (f.freshCheck = null), 'not_checked'],
    [
      'the check type has no fresh check',
      (f) => (f.freshCheck = 'not_verifiable'),
      'not_verifiable',
    ],
  ])('holds the post back when %s', (_name, tweak, reason) => {
    const facts = passing()
    tweak(facts)
    expect(evaluatePostGuard(facts)).toEqual({ ok: false, reason })
  })

  it('an unavailable source that did not confirm the Down does not matter', () => {
    const facts = passing()
    facts.sourcesAvailable = { loc_a: true, loc_b: true }
    expect(evaluatePostGuard(facts).ok).toBe(true)
  })

  it.each([
    ['at the cap', 10],
    ['over the cap', 11],
    ['before the count is known', null],
  ])('posts without the email %s', (_name, sent) => {
    const facts = passing()
    facts.autoEmailsToday = sent
    expect(evaluatePostGuard(facts)).toEqual({ ok: true, email: false })
  })

  it('a cap of zero never emails', () => {
    const facts = passing()
    facts.autoEmailsToday = 0
    facts.emailCap = 0
    expect(evaluatePostGuard(facts)).toEqual({ ok: true, email: false })
  })

  it('checks in order: a paused monitor is reported as paused, not by a later check', () => {
    const facts = passing()
    monitor(facts).pausedAt = new Date()
    monitor(facts).firstUpAt = null
    facts.freshCheck = 'up'
    expect(evaluatePostGuard(facts)).toEqual({ ok: false, reason: 'paused' })
  })
})

describe('checkPostPreconditions', () => {
  it('passes without the fresh check or the cap', () => {
    const { freshCheck: _f, autoEmailsToday: _a, emailCap: _c, ...rest } = passing()
    expect(checkPostPreconditions(rest)).toEqual({ ok: true })
  })
})

describe('LASTING_BLOCK_REASONS', () => {
  it('holds only the reasons that cannot clear while the downtime is open', () => {
    expect([...LASTING_BLOCK_REASONS].sort()).toEqual(['never_up', 'not_verifiable'])
  })
})
