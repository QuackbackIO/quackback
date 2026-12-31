/**
 * The email_verified CSV column: falsy-form parsing (false/0/no,
 * case-insensitive, default TRUE — import shells must be claimable via SSO)
 * and the plumb from prepared rows into ImportUserResolver.resolve. An explicit
 * falsy value opts a dubious address out of the verified default.
 */
import { describe, it, expect, vi } from 'vitest'
import type { PrincipalId, PostStatusId } from '@quackback/ids'
import {
  parseCsvEmailVerified,
  csvRowSchema,
  prepareRows,
  resolveAuthors,
  AUTHOR_REQUIRED_MESSAGE,
  type RowContext,
} from '../import-row-resolver'
import type { ImportUserResolver } from '../user-resolver'

describe('parseCsvEmailVerified', () => {
  it.each(['false', 'FALSE', 'False', '0', 'no', 'NO', ' No '])('parses %j as false', (value) => {
    expect(parseCsvEmailVerified(value)).toBe(false)
  })

  it.each(['', 'true', 'yes', '1', 'verified', 'y', 't', undefined])(
    'parses %j as true (verified default)',
    (value) => {
      expect(parseCsvEmailVerified(value)).toBe(true)
    }
  )
})

describe('csvRowSchema email_verified', () => {
  const baseRow = { title: 'A title', content: 'Some content', author_name: 'Ada' }

  it('defaults to true when the column is absent', () => {
    const parsed = csvRowSchema.parse(baseRow)
    expect(parsed.email_verified).toBe(true)
  })

  it('parses recognized falsy forms as an explicit opt-out', () => {
    for (const value of ['false', 'No', '0']) {
      const parsed = csvRowSchema.parse({ ...baseRow, email_verified: value })
      expect(parsed.email_verified).toBe(false)
    }
  })

  it('treats unrecognized values as the verified default rather than erroring', () => {
    const parsed = csvRowSchema.parse({ ...baseRow, email_verified: 'maybe' })
    expect(parsed.email_verified).toBe(true)
  })
})

describe('csvRowSchema author', () => {
  it('rejects a row with neither author_name nor author_email', () => {
    const parsed = csvRowSchema.safeParse({ title: 'A title', content: 'Some content' })
    expect(parsed.success).toBe(false)
    if (parsed.success) return
    expect(parsed.error.issues[0].message).toBe(AUTHOR_REQUIRED_MESSAGE)
  })

  it('rejects whitespace-only author_name without an email', () => {
    const parsed = csvRowSchema.safeParse({
      title: 'A title',
      content: 'Some content',
      author_name: '   ',
    })
    expect(parsed.success).toBe(false)
  })

  it('accepts author_name alone or author_email alone', () => {
    expect(
      csvRowSchema.safeParse({ title: 'A title', content: 'Some content', author_name: 'Ada' })
        .success
    ).toBe(true)
    expect(
      csvRowSchema.safeParse({
        title: 'A title',
        content: 'Some content',
        author_email: 'ada@example.com',
      }).success
    ).toBe(true)
  })
})

describe('resolveRows email_verified plumb', () => {
  function stubCtx(): RowContext {
    return {
      defaultStatusId: 'post_status_default' as PostStatusId,
      statusMap: new Map(),
      statusNames: new Map(),
      nextActiveStatusPosition: 0,
      tagMap: new Map(),
      boardMap: new Map(),
      readOnlyBoardIds: new Set(),
      boardNames: new Map(),
    }
  }

  function captureResolver() {
    const resolve = vi.fn().mockResolvedValue('principal_resolved' as PrincipalId)
    const resolver = {
      preload: vi.fn(),
      resolve,
      get pendingCount() {
        return 0
      },
    } as unknown as ImportUserResolver
    return { resolver, resolve }
  }

  it('passes the parsed flag through to the user resolver', async () => {
    const { resolver, resolve } = captureResolver()
    const rows = [
      { title: 'T1', content: 'C1', author_email: 'a@example.com', email_verified: 'true' },
      { title: 'T2', content: 'C2', author_email: 'b@example.com', email_verified: 'no' },
      { title: 'T3', content: 'C3', author_email: 'c@example.com', email_verified: '' },
    ]

    const { validRows, errors } = prepareRows(
      rows,
      'board_1' as never,
      0,
      stubCtx(),
      new Set(),
      new Map(),
      new Map()
    )

    await resolveAuthors(validRows, resolver)
    expect(errors).toEqual([])
    expect(validRows).toHaveLength(3)
    expect(resolve).toHaveBeenNthCalledWith(1, 'a@example.com', null, true)
    expect(resolve).toHaveBeenNthCalledWith(2, 'b@example.com', null, false)
    expect(resolve).toHaveBeenNthCalledWith(3, 'c@example.com', null, true)
  })
})
