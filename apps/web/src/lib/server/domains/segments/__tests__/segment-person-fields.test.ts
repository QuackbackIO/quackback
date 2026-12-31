import { describe, it, expect } from 'vitest'
import type { SegmentRules } from '@/lib/server/db'
import {
  EVERY_PERSON_FIELD,
  changedMetadataFields,
  isWellFormedRules,
  segmentReadsChangedField,
  type PersonField,
} from '../segment-person-fields'

const rules = (...conditions: SegmentRules['conditions']): SegmentRules => ({
  match: 'all',
  conditions,
})

describe('segmentReadsChangedField', () => {
  it('matches a rule on the field that changed and ignores the others', () => {
    const byEmail = rules({ attribute: 'email', operator: 'ends_with', value: '@acme.com' })
    expect(segmentReadsChangedField(byEmail, new Set(['email']))).toBe(true)
    expect(segmentReadsChangedField(byEmail, new Set(['name', 'country']))).toBe(false)
  })

  it('reads plan from metadata, and metadata_key from its own key', () => {
    const byPlan = rules({ attribute: 'plan', operator: 'eq', value: 'pro' })
    expect(segmentReadsChangedField(byPlan, new Set(['metadata_key:plan']))).toBe(true)
    expect(segmentReadsChangedField(byPlan, new Set(['metadata_key:tier']))).toBe(false)

    const byKey = rules({
      attribute: 'metadata_key',
      metadataKey: 'beta',
      operator: 'eq',
      value: true,
    })
    expect(segmentReadsChangedField(byKey, new Set(['metadata_key:beta']))).toBe(true)
    expect(segmentReadsChangedField(byKey, new Set(['metadata_key:plan']))).toBe(false)
  })

  it('leaves activity and age rules to the schedule', () => {
    for (const attribute of [
      'post_count',
      'vote_count',
      'comment_count',
      'created_at_days_ago',
      'last_active_days_ago',
    ] as const) {
      const onlyActivity = rules({ attribute, operator: 'gte', value: 1 })
      expect(
        segmentReadsChangedField(
          onlyActivity,
          new Set(['email', 'name', 'metadata_key:plan', 'company'])
        ),
        attribute
      ).toBe(false)
    }
  })

  it('re-evaluates a rule mixing activity with the changed attribute', () => {
    const mixed = rules(
      { attribute: 'post_count', operator: 'gte', value: 3 },
      { attribute: 'country', operator: 'eq', value: 'GB' }
    )
    expect(segmentReadsChangedField(mixed, new Set(['country']))).toBe(true)
  })

  it('maps company predicates to the company link', () => {
    for (const attribute of [
      'company_plan',
      'company_mrr',
      'company_size',
      'company_industry',
    ] as const) {
      expect(
        segmentReadsChangedField(rules({ attribute, operator: 'is_set' }), new Set(['company'])),
        attribute
      ).toBe(true)
    }
    expect(
      segmentReadsChangedField(
        rules({ attribute: 'company_attr', metadataKey: 'tier', operator: 'is_set' }),
        new Set(['company'])
      )
    ).toBe(true)
  })

  it('a person new to the audience reads as every field, activity rules included', () => {
    const all = new Set<PersonField>([EVERY_PERSON_FIELD])
    expect(
      segmentReadsChangedField(
        rules({ attribute: 'created_at_days_ago', operator: 'lt', value: 7 }),
        all
      )
    ).toBe(true)
    expect(segmentReadsChangedField(rules(), all)).toBe(false)
  })

  it('reads nothing from a segment without rules', () => {
    expect(segmentReadsChangedField(null, new Set(['email']))).toBe(false)
  })
})

describe('changedMetadataFields', () => {
  it('reports only keys whose value differs from what was stored', () => {
    const stored = JSON.stringify({ plan: 'pro', seats: 5, beta: true })
    expect(changedMetadataFields(stored, { plan: 'pro', seats: 6 }, [])).toEqual([
      'metadata_key:seats',
    ])
  })

  it('reports a removal only when the key was there', () => {
    const stored = JSON.stringify({ plan: 'pro' })
    expect(changedMetadataFields(stored, {}, ['plan', 'missing'])).toEqual(['metadata_key:plan'])
  })

  it('treats unreadable or empty stored metadata as empty', () => {
    expect(changedMetadataFields('not json', { plan: 'pro' }, [])).toEqual(['metadata_key:plan'])
    expect(changedMetadataFields(null, { plan: 'pro' }, ['gone'])).toEqual(['metadata_key:plan'])
  })
})

describe('stored rules of the wrong shape', () => {
  const good = { attribute: 'plan', operator: 'eq', value: 'pro' }
  const malformed: Array<[string, unknown]> = [
    ['conditions is a string', { match: 'all', conditions: 'oops' }],
    ['conditions is an object', { match: 'all', conditions: { 0: good, length: 1 } }],
    ['conditions is missing', { match: 'all' }],
    ['conditions is null', { match: 'all', conditions: null }],
    ['a condition is null', { match: 'all', conditions: [null, good] }],
    ['a condition is a string', { match: 'all', conditions: [good, 'plan'] }],
    ['a condition is an array', { match: 'all', conditions: [[good]] }],
    ['a condition has no attribute', { match: 'all', conditions: [{ operator: 'eq' }] }],
    ['a condition has a non-string attribute', { match: 'all', conditions: [{ attribute: 7 }] }],
    ['rules is an array', [good]],
    ['rules is a string', 'a string'],
    ['rules is a number', 7],
    ['rules is null', null],
    ['rules is undefined', undefined],
  ]

  it.each(malformed)('isWellFormedRules refuses rules where %s', (_, rules) => {
    expect(isWellFormedRules(rules)).toBe(false)
  })

  it.each(malformed)(
    'segmentReadsChangedField reads nothing, and does not throw, where %s',
    (_, rules) => {
      for (const changed of [['metadata_key:plan'], [EVERY_PERSON_FIELD]] as PersonField[][]) {
        expect(segmentReadsChangedField(rules as SegmentRules, new Set(changed))).toBe(false)
      }
    }
  )

  it('accepts well-formed rules, including ones the evaluator cannot run', () => {
    expect(isWellFormedRules({ match: 'all', conditions: [good] })).toBe(true)
    expect(isWellFormedRules({ match: 'all', conditions: [] })).toBe(true)
    // An unknown attribute or operator is the evaluator's to refuse, per segment.
    expect(isWellFormedRules({ conditions: [{ attribute: 'bogus', operator: 'nope' }] })).toBe(true)
  })
})

describe('a stored attribute named like something every object inherits', () => {
  it.each(['toString', 'constructor', 'valueOf', 'hasOwnProperty', '__proto__', 'isPrototypeOf'])(
    '%s reads no field and does not throw',
    (attribute) => {
      const odd = { match: 'all', conditions: [{ attribute, operator: 'eq', value: 'x' }] }
      expect(
        segmentReadsChangedField(odd as unknown as SegmentRules, new Set(['metadata_key:plan']))
      ).toBe(false)
      const mixed = {
        match: 'any',
        conditions: [
          { attribute, operator: 'eq', value: 'x' },
          { attribute: 'plan', operator: 'eq', value: 'pro' },
        ],
      }
      expect(
        segmentReadsChangedField(mixed as unknown as SegmentRules, new Set(['metadata_key:plan']))
      ).toBe(true)
    }
  )
})
