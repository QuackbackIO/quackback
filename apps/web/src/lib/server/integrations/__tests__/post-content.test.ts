import { describe, expect, it } from 'vitest'
import { buildIntegrationPostContent } from '../post-content'
import { buildLinearIssueBody } from '@/integrations/linear/server/message'
import { buildGitHubIssueBody } from '@/integrations/github/server/message'
import { buildGitLabIssue } from '@/integrations/gitlab/server/message'
import { buildTrelloCard } from '@/integrations/trello/server/message'
import { buildShortcutStoryBody } from '@/integrations/shortcut/server/message'
import { buildClickUpTaskBody } from '@/integrations/clickup/server/message'
import type { PostCreatedEvent } from '@/lib/server/events/types'
import { allOnPrimary } from '@/lib/shared/section-links'
const root = 'https://feedback.test'
const url = `${root}/api/storage/shot.png`
const image = `![Screenshot](${url})`
const content =
  'a'.repeat(1997 - (image.length - 1)) + '![Screenshot](/api/storage/shot.png) trailing'
const event: PostCreatedEvent = {
  id: 'event',
  type: 'post.created',
  timestamp: new Date().toISOString(),
  actor: { type: 'service' },
  data: {
    post: {
      id: 'post',
      boardId: 'board',
      boardSlug: 'bugs',
      title: 'Title',
      voteCount: 1,
      content,
    },
  },
}
describe('shared integration media content', () => {
  it.each([
    ['Linear', (e: PostCreatedEvent) => buildLinearIssueBody(e, allOnPrimary(root)).description],
    ['GitHub', (e: PostCreatedEvent) => buildGitHubIssueBody(e, allOnPrimary(root)).body],
    ['GitLab', (e: PostCreatedEvent) => buildGitLabIssue(e, allOnPrimary(root)).description],
    ['Trello', (e: PostCreatedEvent) => buildTrelloCard(e, allOnPrimary(root)).desc],
    [
      'Shortcut',
      (e: PostCreatedEvent) => buildShortcutStoryBody(e, allOnPrimary(root)).description,
    ],
    ['ClickUp', (e: PostCreatedEvent) => buildClickUpTaskBody(e, allOnPrimary(root)).description],
  ] as const)('%s preserves an image cut at the closing parenthesis', (_provider, build) => {
    const body = build(event)
    expect(body).toContain(image)
    expect(body.split(url)).toHaveLength(2)
    expect(body).toContain('**Attachments**')
  })
  it('preserves late HTML media and does not duplicate complete inline media', () => {
    const body = buildIntegrationPostContent(
      `${image}\n${'x'.repeat(2200)}<video src="/clip.mp4"></video>`,
      root
    )
    expect(body.split(url)).toHaveLength(2)
    expect(body).toContain(`[Video: clip.mp4](${root}/clip.mp4)`)
    expect(body).not.toContain(`![Video:`)
  })
  it('lets Linear opt into its video ingestion syntax', () => {
    expect(buildIntegrationPostContent('[clip](/clip.mp4)', root, { embedVideos: true })).toBe(
      `![Video: clip](${root}/clip.mp4)`
    )
  })
})

describe('markdown links and images in post content', () => {
  const site = 'https://acme.example'

  it.each([
    [
      'An image ![shot](/api/storage/a.png) and a [link](/b/x "Title") done.',
      'An image ![shot](https://acme.example/api/storage/a.png) and a [link](https://acme.example/b/x "Title") done.',
    ],
    [
      '![alt](https://cdn.example/a.png "A title") ![second](/x.png   "spaced   title")',
      '![alt](https://cdn.example/a.png "A title") ![second](https://acme.example/x.png "spaced title")',
    ],
    [
      'Link with parens [a](https://x.test/a_(b)) after',
      'Link with parens [a](https://x.test/a_(b)) after',
    ],
    [
      'Nested [![img](/i.png)](/target) y',
      'Nested [![img](https://acme.example/i.png)](/target) y',
    ],
    ['Brackets [a]b](/c.png) and ![a]b](/d.png)', 'Brackets [a]b](/c.png) and ![a]b](/d.png)'],
  ])('%j', (source, expected) => {
    expect(buildIntegrationPostContent(source, site)).toBe(expected)
  })

  it('embeds a linked video only when asked to', () => {
    const source = 'Video link [clip](/api/storage/v.mp4) and ![vid](/api/storage/w.webm)'
    expect(buildIntegrationPostContent(source, site)).toBe(
      'Video link [clip](https://acme.example/api/storage/v.mp4) and ![vid](https://acme.example/api/storage/w.webm)'
    )
    expect(buildIntegrationPostContent(source, site, { embedVideos: true })).toBe(
      'Video link ![Video: clip](https://acme.example/api/storage/v.mp4) and ![vid](https://acme.example/api/storage/w.webm)'
    )
  })
})

describe('post content built to be slow to scan', () => {
  const BUDGET_MS = 5_000
  const repeatTo = (unit: string, length: number) => unit.repeat(Math.floor(length / unit.length))

  it.each([
    ['unclosed image targets', '![]('],
    ['unclosed link targets', '[](['],
  ])('builds 3,000 characters of %s within the budget', (_name, unit) => {
    const source = repeatTo(unit, 3_000)
    const started = performance.now()
    buildIntegrationPostContent(source, 'https://acme.example')
    expect(performance.now() - started).toBeLessThan(BUDGET_MS)
  })
})
