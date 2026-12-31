import { describe, it, expect, vi, afterEach } from 'vitest'
import {
  createChangelogSchema,
  publishedAtToPublishState,
  toPublishState,
  updateChangelogSchema,
} from '../changelog'
import { MAX_MARKDOWN_LENGTH, MARKDOWN_TOO_LONG } from '../../markdown-length'

describe('publishedAtToPublishState', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('should return draft when publishedAt is undefined', () => {
    expect(publishedAtToPublishState(undefined)).toEqual({ type: 'draft' })
  })

  it('should return draft when publishedAt is empty string', () => {
    expect(publishedAtToPublishState('')).toEqual({ type: 'draft' })
  })

  it('should return published with the past date preserved (backdating)', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2025-06-15T12:00:00Z'))

    const result = publishedAtToPublishState('2025-06-01T00:00:00Z')
    expect(result).toEqual({
      type: 'published',
      publishAt: new Date('2025-06-01T00:00:00Z'),
    })
  })

  it('should return published with publishAt when publishedAt equals current time', () => {
    vi.useFakeTimers()
    const now = new Date('2025-06-15T12:00:00Z')
    vi.setSystemTime(now)

    // At the exact same millisecond, publishDate > new Date() is false, so it's published
    const result = publishedAtToPublishState('2025-06-15T12:00:00Z')
    expect(result).toEqual({
      type: 'published',
      publishAt: new Date('2025-06-15T12:00:00Z'),
    })
  })

  it('should return scheduled with publishAt date when publishedAt is in the future', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2025-06-15T12:00:00Z'))

    const result = publishedAtToPublishState('2025-12-25T00:00:00Z')
    expect(result).toEqual({
      type: 'scheduled',
      publishAt: new Date('2025-12-25T00:00:00Z'),
    })
  })
})

describe('toPublishState', () => {
  it('should return draft for draft status', () => {
    expect(toPublishState('draft', null)).toEqual({ type: 'draft' })
  })

  it('should return published with publishAt preserved for published status', () => {
    expect(toPublishState('published', '2025-01-01T00:00:00Z')).toEqual({
      type: 'published',
      publishAt: new Date('2025-01-01T00:00:00Z'),
    })
  })

  it('should return published with undefined publishAt when date is null', () => {
    expect(toPublishState('published', null)).toEqual({
      type: 'published',
      publishAt: undefined,
    })
  })

  it('should return scheduled with date for scheduled status', () => {
    const result = toPublishState('scheduled', '2025-12-25T00:00:00Z')
    expect(result).toEqual({
      type: 'scheduled',
      publishAt: new Date('2025-12-25T00:00:00Z'),
    })
  })

  it('should return scheduled with current date when publishedAt is null', () => {
    const result = toPublishState('scheduled', null)
    expect(result.type).toBe('scheduled')
    if (result.type === 'scheduled') {
      expect(result.publishAt).toBeInstanceOf(Date)
    }
  })
})

describe('how long an entry may be', () => {
  const longest = 'a'.repeat(MAX_MARKDOWN_LENGTH)
  const entry = { title: 'Title', publishState: { type: 'draft' } }

  it('takes an entry and an edit as long as the limit', () => {
    expect(createChangelogSchema.safeParse({ ...entry, content: longest }).success).toBe(true)
    expect(updateChangelogSchema.safeParse({ id: 'changelog_1', content: longest }).success).toBe(
      true
    )
  })

  it('refuses one character more, and says how long it may be', () => {
    const tooLong = `${longest}a`
    for (const parsed of [
      createChangelogSchema.safeParse({ ...entry, content: tooLong }),
      updateChangelogSchema.safeParse({ id: 'changelog_1', content: tooLong }),
    ]) {
      expect(parsed.success).toBe(false)
      expect(parsed.error?.issues.map((issue) => issue.message)).toEqual([MARKDOWN_TOO_LONG])
    }
  })
})
