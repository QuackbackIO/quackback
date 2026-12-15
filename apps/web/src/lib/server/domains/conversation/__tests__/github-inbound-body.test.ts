/**
 * The body of a GitHub issue or comment, as the inbox stores it. GitHub
 * takes no body over 65,536 characters, so a longer one did not come from
 * it as written, and no more of it than that is read.
 */
import { describe, expect, it } from 'vitest'
import { GITHUB_BODY_LIMIT, markdownBody } from '../conversation.github-inbound-store'

describe('a GitHub body', () => {
  it('is read whole at the longest GitHub takes', () => {
    const body = 'Some words. '.repeat(GITHUB_BODY_LIMIT / 12).padEnd(GITHUB_BODY_LIMIT, 'a')
    expect(body.length).toBe(GITHUB_BODY_LIMIT)
    expect(markdownBody(body).content).toBe(body)
  })

  it('is cut at the longest GitHub takes when it is longer', () => {
    const body = `${'a'.repeat(GITHUB_BODY_LIMIT)}b and more`
    const { content, contentJson } = markdownBody(body)
    expect(content).toBe('a'.repeat(GITHUB_BODY_LIMIT))
    expect(JSON.stringify(contentJson)).not.toContain('b and more')
  })

  it('counts a character outside the basic plane once, as GitHub does, and never cuts one in two', () => {
    const whole = '😀'.repeat(GITHUB_BODY_LIMIT)
    expect(whole.length).toBe(2 * GITHUB_BODY_LIMIT)
    expect(markdownBody(whole).content).toBe(whole)

    const { content } = markdownBody(`a${whole}`)
    expect(content).toBe(`a${'😀'.repeat(GITHUB_BODY_LIMIT - 1)}`)
  })

  it('is nothing when it is blank', () => {
    expect(markdownBody('  \n ')).toEqual({ content: '', contentJson: null })
    expect(markdownBody(null)).toEqual({ content: '', contentJson: null })
  })
})
