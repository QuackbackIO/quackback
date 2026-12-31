/**
 * Enforcement for the authored-content re-attribution registry: every
 * reference that aborts the principal delete must have a step. That is a
 * RESTRICT or NO ACTION reference, and a SET NULL one on a NOT NULL column,
 * which Postgres tries to clear and cannot. A new one added without a step
 * reintroduces the failure that surfaces to an admin as a generic database
 * error, so it fails here with instructions instead.
 *
 * The walk reads the schema rather than a hand-kept list, so it cannot drift
 * from the tables that actually exist. CASCADE references, and SET NULL ones on
 * a nullable column, are deliberately out of scope: Postgres already resolves
 * them, and they carry derived or actor state rather than authored content.
 */
import { describe, it, expect } from 'vitest'
import { getTableName, is } from 'drizzle-orm'
import { PgTable, getTableConfig } from 'drizzle-orm/pg-core'
// The walk must see the FULL schema; the app barrel (@/lib/server/db) is a
// curated re-export, and a table missing from it would escape this audit.
// oxlint-disable-next-line no-restricted-imports
import * as schema from '@quackback/db/schema'
import { toUuid } from '@quackback/ids'
import {
  DELETED_USER_PRINCIPAL_ID,
  REATTRIBUTE_STEPS,
  type ReattributeStep,
} from '../principal-reattribute'

/** Every `table.column` whose FK to principal.id aborts deleting the principal. */
function walkBlockingReferences(): Set<string> {
  const hits = new Set<string>()
  for (const exported of Object.values(schema)) {
    if (!is(exported, PgTable)) continue
    const tableName = getTableName(exported)
    if (tableName === 'principal') continue // the referenced entity itself
    for (const fk of getTableConfig(exported).foreignKeys) {
      const ref = fk.reference()
      if (getTableName(ref.foreignTable) !== 'principal') continue
      // Drizzle leaves onDelete unset for Postgres's default, NO ACTION.
      const refuses = !fk.onDelete || fk.onDelete === 'restrict' || fk.onDelete === 'no action'
      for (const column of ref.columns) {
        if (refuses || (fk.onDelete === 'set null' && column.notNull)) {
          hits.add(`${tableName}.${column.name}`)
        }
      }
    }
  }
  return hits
}

/** The schema walk is pure and the schema is fixed; compute it once for the suite. */
const BLOCKING_REFERENCES = walkBlockingReferences()

/** Pure checker so the failure mode itself is testable (see below). */
function auditCoverage(steps: readonly Pick<ReattributeStep, 'table' | 'column'>[]): string[] {
  const covered = new Set(steps.map((s) => `${s.table}.${s.column}`))
  const violations: string[] = []

  for (const key of BLOCKING_REFERENCES) {
    if (!covered.has(key)) {
      violations.push(
        `${key} is a reference to principal.id that blocks deleting it, with no re-attribution step. ` +
          `Add one to REATTRIBUTE_STEPS in principal-reattribute.ts, otherwise removing a portal ` +
          `user who owns one of these rows fails with a raw database error.`
      )
    }
  }
  for (const step of steps) {
    const key = `${step.table}.${step.column}`
    if (!BLOCKING_REFERENCES.has(key)) {
      violations.push(
        `Stale step: ${key} is no longer a reference that blocks deleting a principal; ` +
          `remove it from REATTRIBUTE_STEPS.`
      )
    }
  }
  return violations
}

describe('principal re-attribution completeness', () => {
  it('finds the references the removal path trips over', () => {
    expect(BLOCKING_REFERENCES.has('posts.principal_id')).toBe(true)
    expect(BLOCKING_REFERENCES.has('post_comments.principal_id')).toBe(true)
    expect(BLOCKING_REFERENCES.has('conversations.visitor_principal_id')).toBe(true)
    // SET NULL on a NOT NULL column: Postgres cannot clear it.
    expect(BLOCKING_REFERENCES.has('post_edit_history.editor_principal_id')).toBe(true)
    expect(BLOCKING_REFERENCES.has('post_comment_edit_history.editor_principal_id')).toBe(true)
    // Cascade and nullable set-null references are resolved by Postgres, not by a step.
    expect(BLOCKING_REFERENCES.has('post_votes.principal_id')).toBe(false)
    expect(BLOCKING_REFERENCES.has('posts.owner_principal_id')).toBe(false)
  })

  it('every blocking reference to a principal has a re-attribution step', () => {
    expect(auditCoverage(REATTRIBUTE_STEPS)).toEqual([])
  })

  it('fails with guidance when a step is missing', () => {
    const withoutPosts = REATTRIBUTE_STEPS.filter((s) => s.table !== 'posts')
    const violations = auditCoverage(withoutPosts)
    expect(violations.some((v) => v.includes('posts.principal_id'))).toBe(true)
    expect(violations.some((v) => v.includes('REATTRIBUTE_STEPS'))).toBe(true)
  })

  it('fails when a step goes stale', () => {
    const violations = auditCoverage([
      ...REATTRIBUTE_STEPS,
      { table: 'ghost_table', column: 'principal_id' },
    ])
    expect(violations.some((v) => v.includes('Stale step: ghost_table.principal_id'))).toBe(true)
  })

  it('documents why each piece of content outlives its author', () => {
    for (const step of REATTRIBUTE_STEPS) {
      expect(step.description.length, `${step.table}.${step.column}`).toBeGreaterThan(0)
    }
  })
})

describe('deleted-user placeholder id', () => {
  it('is the nil UUID, so the literal and the stored uuid cannot drift apart', () => {
    expect(toUuid(DELETED_USER_PRINCIPAL_ID)).toBe('00000000-0000-0000-0000-000000000000')
  })
})
