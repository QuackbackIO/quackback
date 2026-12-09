import { describe, expect, it } from 'vitest'
import { resolveWidgetAssistant, showsTeamFaces } from '../assistant-presence'

describe('resolveWidgetAssistant', () => {
  it('fronts with the AI when it is enabled and responding', () => {
    expect(
      resolveWidgetAssistant(true, {
        enabled: true,
        respond: true,
        name: ' Robo ',
        avatarUrl: 'a.png',
      })
    ).toEqual({ name: 'Robo', avatarUrl: 'a.png' })
  })

  it('falls back to the product name and no avatar', () => {
    expect(resolveWidgetAssistant(true, { enabled: true, respond: true, name: ' ' })).toEqual({
      name: 'Quackback AI',
      avatarUrl: null,
    })
  })

  it('presents the team when the AI is enabled but paused', () => {
    expect(resolveWidgetAssistant(true, { enabled: true, respond: false })).toBeNull()
    expect(resolveWidgetAssistant(true, { enabled: true })).toBeNull()
  })

  it('presents the team when the AI is off or the messenger tab is off', () => {
    expect(resolveWidgetAssistant(true, { enabled: false, respond: true })).toBeNull()
    expect(resolveWidgetAssistant(false, { enabled: true, respond: true })).toBeNull()
    expect(resolveWidgetAssistant(true, undefined)).toBeNull()
  })
})

describe('showsTeamFaces', () => {
  it('shows the team when the AI is off or paused', () => {
    expect(showsTeamFaces(undefined)).toBe(true)
    expect(showsTeamFaces({ messenger: { assistant: { enabled: true, respond: false } } })).toBe(
      true
    )
  })

  it('hides the team when the AI is enabled and answering', () => {
    expect(showsTeamFaces({ messenger: { assistant: { enabled: true, respond: true } } })).toBe(
      false
    )
  })

  it('hides the team when team avatars are turned off', () => {
    expect(showsTeamFaces({ home: { showTeamAvatars: false } })).toBe(false)
  })
})
