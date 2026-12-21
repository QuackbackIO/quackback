// @vitest-environment node
/** When workflow messages are translated: the Conversations switch and a model. */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ model: 'm' as string | null, on: true, down: false }))
vi.mock('@/lib/server/domains/ai/translate-call', () => ({
  translationModelFor: (feature: string) =>
    feature === 'workflowTranslation' ? state.model : null,
}))
vi.mock('@/lib/server/domains/settings/settings.service', () => ({
  getLanguageConfig: async () => {
    if (state.down) throw new Error('settings down')
    return { translateConversations: state.on }
  },
}))

import { workflowMessagesTranslate } from '../workflow-translation-language'
import { triggerSettingsSchema } from '../workflow.schemas'

beforeEach(() => Object.assign(state, { model: 'm', on: true, down: false }))

describe('workflowMessagesTranslate', () => {
  it('follows the Conversations switch', async () => {
    expect(await workflowMessagesTranslate()).toBe(true)
    state.on = false
    expect(await workflowMessagesTranslate()).toBe(false)
  })

  it.each([{ model: null }, { down: true }])('sends the originals with %o', async (over) => {
    Object.assign(state, over)
    expect(await workflowMessagesTranslate()).toBe(false)
  })
})

describe("a workflow's own stored switch", () => {
  it('is no part of its settings, and never fails them', () => {
    expect(triggerSettingsSchema.safeParse({ autoTranslate: 'stale' }).success).toBe(true)
  })
})
