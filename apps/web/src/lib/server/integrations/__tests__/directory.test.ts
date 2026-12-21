import { describe, expect, it } from 'vitest'
import { directorySummary } from '../directory'

const mapping = (eventType: string, channelId?: string, enabled = true) => ({
  eventType,
  actionConfig: { channelId },
  enabled,
})

describe('integration directory summaries', () => {
  it('distinguishes a ClickUp workspace from a selected space', () => {
    const row = { integrationType: 'clickup', config: { teamId: 'workspace' }, eventMappings: [] }
    expect(directorySummary(row).hasParent).toBe(false)
    expect(
      directorySummary({ ...row, config: { ...row.config, spaceId: 'space' } }).hasParent
    ).toBe(true)
  })

  it('counts distinct enabled events and actual channels, including a legacy default, without returning destinations', () => {
    const result = directorySummary({
      integrationType: 'slack',
      config: { channelId: 'private-a', botToken: 'secret' },
      eventMappings: [
        mapping('post.created'),
        mapping('post.created', 'private-a'),
        mapping('post.created', 'private-b'),
        mapping('status.incident_created', 'private-b'),
        mapping('status.incident_updated', 'private-c', false),
      ],
    })
    expect(result).toEqual({
      eventCount: 2,
      channelCount: 2,
      hasDestination: true,
      hasParent: false,
    })
  })

  it('keeps incomplete setup distinct from channels with no enabled events', () => {
    const config = {}
    const integrationType = 'discord'
    expect(
      directorySummary({ integrationType, config, eventMappings: [mapping('post.created')] })
    ).toMatchObject({ hasDestination: false, eventCount: 0, channelCount: 0 })
    expect(
      directorySummary({
        integrationType,
        config,
        eventMappings: [mapping('post.created', 'private', false)],
      })
    ).toMatchObject({ hasDestination: true, eventCount: 0, channelCount: 0 })
  })

  it('does not count per-event overrides on a single destination or expose webhook URLs', () => {
    const result = directorySummary({
      integrationType: 'zapier',
      config: { channelId: 'https://example.test/private-token' },
      eventMappings: [mapping('post.created', 'a'), mapping('comment.created', 'b')],
    })
    expect(result).toEqual({
      hasDestination: true,
      hasParent: false,
      eventCount: 2,
      channelCount: 1,
    })
  })

  it.each([
    ['jira', 'PROJ', true],
    ['jira', 'PROJ:', false],
    ['azure_devops', 'Project', false],
    ['azure_devops', 'Project:Bug', true],
    ['github', '', false],
  ] as const)(
    'checks the saved destination for %s (%s)',
    (integrationType, channelId, expected) => {
      const summary = directorySummary({
        integrationType,
        config: { channelId },
        eventMappings: [],
      })
      expect(summary.hasDestination).toBe(expected)
    }
  )
})
