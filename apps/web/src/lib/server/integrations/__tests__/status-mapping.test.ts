import { describe, it, expect } from 'vitest'
import {
  resolveTicketStatusMapping,
  postReviewStatus,
  normaliseStatusRules,
  legacyStatusMappings,
  inboundStatusRule,
  outboundStatusRule,
  validateStatusRules,
  type StatusRule,
} from '../status-mapping'

describe('resolveTicketStatusMapping', () => {
  it('resolves a mapped external status to a ticket status id', () => {
    expect(resolveTicketStatusMapping('Closed', { Closed: 'ticket_status_x' })).toBe(
      'ticket_status_x'
    )
  })

  it('returns null for missing mappings, explicit ignores, and undefined config', () => {
    expect(resolveTicketStatusMapping('Closed', undefined)).toBeNull()
    expect(resolveTicketStatusMapping('Closed', {})).toBeNull()
    expect(resolveTicketStatusMapping('Closed', { Closed: null })).toBeNull()
  })
})

function makeRule(overrides: Partial<StatusRule> = {}): StatusRule {
  return {
    id: crypto.randomUUID(),
    postStatusId: 'done',
    externalStatus: 'Closed',
    direction: 'both',
    boardId: null,
    notify: true,
    ...overrides,
  }
}

describe('post status rules', () => {
  it.each([
    [{}, []],
    [{ statusMappings: { Open: null }, pushStatusMappings: null }, []],
    [{ statusMappings: { Closed: 'done' } }, ['from_remote']],
    [{ pushStatusMappings: { done: 'Closed' } }, ['to_remote']],
    [{ statusMappings: { Closed: 'done' }, pushStatusMappings: { done: 'Closed' } }, ['both']],
    [
      { statusMappings: { Closed: 'done' }, pushStatusMappings: { done: 'Merged' } },
      ['from_remote', 'to_remote'],
    ],
    [
      {
        statusRules: [],
        statusMappings: { Closed: 'done' },
        pushStatusMappings: { done: 'Merged' },
      },
      [],
    ],
  ] as const)(
    'normalises %o without writing or changing old notice defaults',
    (config, directions) => {
      const input = Object.freeze(config)
      const rules = normaliseStatusRules(input)
      expect(rules.map((r) => r.direction)).toEqual(directions)
      expect(normaliseStatusRules(input)).toEqual(rules)
      for (const rule of rules)
        expect(rule).toMatchObject({ postStatusId: 'done', boardId: null, notify: true })
    }
  )

  it('does not fall back to old maps on malformed explicit rules', () => {
    expect(
      normaliseStatusRules({
        statusRules: [{ externalStatus: 'A' }],
        statusMappings: { A: 'done' },
      })
    ).toEqual([])
  })
  it('preserves standalone legacy proposals but never consults them after an explicit opt-out', () => {
    const config = { pushStatusMappings: { done: 'Closed' } }
    expect(postReviewStatus(config, 'done', 'one')).toBe('Closed')
    expect(
      postReviewStatus({ ...config, statusRules: [], statusSyncEnabled: true }, 'done', 'one')
    ).toBeUndefined()
    expect(
      postReviewStatus(
        { ...config, statusRules: [makeRule()], statusSyncEnabled: false },
        'done',
        'one'
      )
    ).toBeUndefined()
  })
  it('resolves exact names, direction, board and first match in both directions', () => {
    const rules = [
      makeRule({ boardId: 'one', direction: 'to_remote' }),
      makeRule({ direction: 'from_remote' }),
      makeRule({ boardId: 'one' }),
      makeRule({ externalStatus: 'Resolved' }),
    ]
    expect(inboundStatusRule(rules, 'Closed', 'one')).toBe(rules[1])
    expect(inboundStatusRule(rules, 'closed', 'one')).toBeUndefined()
    expect(outboundStatusRule(rules, 'done', 'one')).toBe(rules[0])
    expect(outboundStatusRule(rules, 'done', 'two')).toBe(rules[3])
    expect(outboundStatusRule(rules, 'planned', 'one')).toBeUndefined()
  })
  it('preserves representable legacy mappings, without turning scoped or quiet moves into announcements', () => {
    const rules = [
      makeRule(),
      makeRule({ direction: 'from_remote', externalStatus: 'Cancelled', notify: false }),
      makeRule({ boardId: 'one', postStatusId: 'todo', externalStatus: 'Open' }),
      makeRule({ boardId: null, externalStatus: 'Open', postStatusId: 'todo' }),
    ]
    expect(legacyStatusMappings(rules)).toEqual({
      statusMappings: { Closed: 'done' },
      pushStatusMappings: { done: 'Closed' },
    })
  })
  it('refuses ambiguous inbound pairs and missing destinations with a row id', () => {
    const choices = {
      boards: new Set(['one']),
      statuses: new Set(['done']),
      external: new Set(['Closed']),
    }
    const first = makeRule()
    const next = makeRule({ direction: 'from_remote' })
    expect(validateStatusRules([first, next], choices)).toEqual({
      ok: false,
      code: 'duplicate',
      ruleId: next.id,
      externalStatus: 'Closed',
    })
    expect(validateStatusRules([first, { ...next, boardId: 'one' }], choices)).toBeNull()
    expect(validateStatusRules([first, { ...next, direction: 'to_remote' }], choices)).toBeNull()
    for (const patch of [
      { boardId: 'old' },
      { postStatusId: 'gone' },
      { externalStatus: 'closed' },
    ]) {
      expect(validateStatusRules([{ ...next, ...patch }], choices)).toMatchObject({
        ok: false,
        ruleId: next.id,
        code: 'unavailable',
      })
    }
  })
})
