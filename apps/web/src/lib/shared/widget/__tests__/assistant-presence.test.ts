import { describe, expect, it } from 'vitest'
import { resolveWidgetAssistant } from '../assistant-presence'

describe('resolveWidgetAssistant', () => {
  it('fronts with the AI while the server says it answers', () => {
    expect(resolveWidgetAssistant(true, { name: ' Robo ', avatarUrl: 'a.png' })).toEqual({
      name: 'Robo',
      avatarUrl: 'a.png',
    })
  })

  it('falls back to the product name and no avatar', () => {
    expect(resolveWidgetAssistant(true, { name: ' ' })).toEqual({
      name: 'Quackback AI',
      avatarUrl: null,
    })
    expect(resolveWidgetAssistant(true, undefined)).toEqual({
      name: 'Quackback AI',
      avatarUrl: null,
    })
  })

  it('presents the team whenever the AI does not answer', () => {
    expect(resolveWidgetAssistant(false, { name: 'Robo', avatarUrl: 'a.png' })).toBeNull()
    expect(resolveWidgetAssistant(false, undefined)).toBeNull()
  })
})
