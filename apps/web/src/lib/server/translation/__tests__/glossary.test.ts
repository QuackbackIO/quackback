// @vitest-environment node
/** Every translation prompt carries the workspace's glossary. */
import { describe, it, expect, vi } from 'vitest'

const read = vi.hoisted(() => ({ glossary: vi.fn() }))
vi.mock('@/lib/server/domains/settings/supported-languages', () => ({
  getTranslationGlossary: read.glossary,
}))

import { EMPTY_GLOSSARY, glossaryFor, glossaryPromptLines } from '../glossary'
import { buildTranslationPrompt } from '@/lib/server/domains/help-center/help-center-auto-translate.service'
import { buildChangelogTranslationPrompt } from '@/lib/server/domains/changelog/changelog-translate.service'
import {
  buildBodyPrompt,
  buildTitlesPrompt,
  postSourceHash,
} from '@/lib/server/domains/posts/post-translation.prompt'
import { buildInboxTranslationPrompt } from '@/lib/server/domains/conversation/conversation-translation.service'
import {
  blockSourceHash,
  buildBlockTranslationPrompt,
} from '@/lib/server/domains/workflows/workflow-translation'
import { buildTransformSystemPrompts } from '@/lib/server/domains/assistant/copilot-transform'

const glossary = {
  protectedTerms: ['Acme', 'Acme Pro'],
  fixedTranslations: [{ term: 'Board', translation: 'Tableau' }],
}
const LINES =
  '\n\nNever translate these terms; keep them exactly as written: Acme, Acme Pro.' +
  '\n\nAlways translate these terms exactly this way:\n- Board -> Tableau'

describe('glossaryPromptLines', () => {
  it('names the words kept as written and the words translated one way', () => {
    expect(glossaryPromptLines(glossary)).toBe(LINES)
  })

  it('says nothing for an empty glossary', () => {
    expect(glossaryPromptLines(EMPTY_GLOSSARY)).toBe('')
  })
})

describe('glossaryFor', () => {
  it('translates without the glossary when it cannot be read', async () => {
    read.glossary.mockRejectedValueOnce(new Error('settings down'))
    expect(await glossaryFor('fr')).toEqual(EMPTY_GLOSSARY)
  })
})

describe.each([
  [
    'articles',
    buildTranslationPrompt({ title: 'T', description: null, content: 'C', locale: 'fr', glossary })
      .system,
  ],
  [
    'changelog',
    buildChangelogTranslationPrompt({ title: 'T', content: 'C', locale: 'fr', glossary }).system,
  ],
  [
    'post titles',
    buildTitlesPrompt({ titles: [{ id: 'a', title: 'T' }], targetLocale: 'fr', glossary }).system,
  ],
  [
    'post body',
    buildBodyPrompt({ title: 'T', markdown: 'C', targetLocale: 'fr', glossary }).system,
  ],
  ['conversation', buildInboxTranslationPrompt({ text: 'T', targetLocale: 'fr', glossary }).system],
  [
    'workflow',
    buildBlockTranslationPrompt({ markdown: 'C', labels: [], targetLocale: 'fr', glossary }).system,
  ],
  ['copilot', buildTransformSystemPrompts('translate', 'T', null, 'French', glossary)[0]],
])('the %s prompt', (_name, system) => {
  it('carries the glossary', () => {
    expect(system).toContain(LINES)
  })
})

describe('cached translations', () => {
  const post = { title: 'T', content: 'C' }
  const block = {
    kind: 'message',
    body: { type: 'doc', content: [] },
  } as unknown as Parameters<typeof blockSourceHash>[0]

  it('are made again when the glossary changes, and stay when it is empty', () => {
    expect(postSourceHash(post, EMPTY_GLOSSARY)).toBe(
      // sha256 of {"v":1,"title":"T","content":"C"}: rows stored before the glossary.
      'aa4b98fef20ac490e11f9a78cfcdaf177080534f0dc07e57ffe7b16afbe1729e'
    )
    expect(postSourceHash(post, glossary)).not.toBe(postSourceHash(post, EMPTY_GLOSSARY))
    expect(blockSourceHash(block, 'en', glossary)).not.toBe(
      blockSourceHash(block, 'en', EMPTY_GLOSSARY)
    )
  })
})
