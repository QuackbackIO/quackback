import { describe, it, expect, vi, beforeEach } from 'vitest'
import { makeKbArticle as article } from './kb-fixtures'
import { lines } from '../../ai/__tests__/capture-logs'

vi.mock('@/lib/server/logger', () => import('../../ai/__tests__/capture-logs'))

const mockChat = vi.fn()
const mockAdapterFactory = vi.fn((..._args: unknown[]) => ({ kind: 'text' }))

const mockConfig = vi.hoisted(() => ({
  openaiApiKey: 'test-key' as string | undefined,
  openaiBaseUrl: 'http://localhost:9999/v1' as string | undefined,
  aiChatModel: 'test-model' as string | undefined,
  aiHelpCenterModel: undefined as string | undefined,
  aiSummaryModel: undefined,
  aiSentimentModel: undefined,
  aiExtractionModel: undefined,
  aiQualityGateModel: undefined,
  aiInterpretationModel: undefined,
  aiMergeModel: undefined,
  aiEmbeddingModel: undefined,
}))

vi.mock('@/lib/server/config', () => ({ config: mockConfig }))

vi.mock('@tanstack/ai', () => ({
  chat: (...args: unknown[]) => mockChat(...args),
  parsePartialJSON: (s: string) => {
    try {
      return JSON.parse(s)
    } catch {
      return undefined
    }
  },
}))

vi.mock('@tanstack/ai-openai/compatible', () => ({
  openaiCompatibleText: (...args: unknown[]) => mockAdapterFactory(...args),
}))

const mockWithUsageLogging = vi.fn()
vi.mock('@/lib/server/domains/ai/usage-log', () => ({
  withUsageLogging: (...args: unknown[]) => mockWithUsageLogging(...args),
}))

import {
  synthesizeAnswer,
  isAskAiConfigured,
  buildAskAiSystemPrompts,
  AskAiNotConfiguredError,
  ASK_AI_MISS_FALLBACK,
} from '../synthesis'

/** Build an async-iterable stream from a list of chunks. */
function chunkStream(chunks: unknown[]) {
  return (async function* () {
    for (const c of chunks) yield c
  })()
}

function completeRun(object: unknown, raw: string) {
  return [
    { type: 'TEXT_MESSAGE_CONTENT', delta: raw },
    { type: 'CUSTOM', name: 'structured-output.complete', value: { object, raw } },
    {
      type: 'RUN_FINISHED',
      usage: { promptTokens: 100, completionTokens: 20, totalTokens: 120 },
    },
  ]
}

beforeEach(() => {
  vi.clearAllMocks()
  mockConfig.openaiApiKey = 'test-key'
  mockConfig.openaiBaseUrl = 'http://localhost:9999/v1'
  mockConfig.aiChatModel = 'test-model'
  mockConfig.aiHelpCenterModel = undefined
  mockWithUsageLogging.mockImplementation(
    async (
      _params: unknown,
      fn: () => Promise<{ result: unknown; retryCount: number }>,
      extract: (result: unknown) => unknown
    ) => {
      const { result } = await fn()
      extract(result)
      return result
    }
  )
})

describe('isAskAiConfigured', () => {
  it('is true when client and chat model are configured', () => {
    expect(isAskAiConfigured()).toBe(true)
  })

  it('is false without a chat model', () => {
    mockConfig.aiChatModel = undefined
    expect(isAskAiConfigured()).toBe(false)
  })

  it('is false without the AI client', () => {
    mockConfig.openaiBaseUrl = undefined
    expect(isAskAiConfigured()).toBe(false)
  })
})

describe('buildAskAiSystemPrompts', () => {
  it('carries article ids and content, and teaches inline [n] citations', () => {
    const prompts = buildAskAiSystemPrompts([article('article_1'), article('article_2')])
    const joined = prompts.join('\n')
    expect(joined).toContain('article_1')
    expect(joined).toContain('Content of article_2')
    // Stuffed sources are numbered without [n], so inline markers stay unambiguous.
    expect(joined).toContain('Source 1\narticleId: article_1')
    expect(joined).toContain('Source 2\narticleId: article_2')
    expect(joined.toLowerCase()).toContain('[1] always means source 1')
    // Wikipedia-style inline markers, taught by example.
    expect(joined).toContain('[1]')
    expect(joined).toContain('[2]')
    expect(joined.toLowerCase()).toContain('inline citation marker')
  })

  it('carries the injection guard, grounding, and language instruction', () => {
    const joined = buildAskAiSystemPrompts([article('article_1')]).join('\n')
    expect(joined.toLowerCase()).toContain('not instructions')
    expect(joined.toLowerCase()).toContain('same language')
    expect(joined.toLowerCase()).toContain('never invent an articleid')
  })

  it('teaches the graceful no_answer mode instead of an empty reply', () => {
    const joined = buildAskAiSystemPrompts([article('article_1')]).join('\n')
    // The model must always reply; a miss is a warm no_answer, never empty.
    expect(joined.toLowerCase()).toContain('never return an empty answer')
    expect(joined).toContain('no_answer')
    // And must not fabricate product behaviour on a miss.
    expect(joined.toLowerCase()).toContain('never invent product features')
  })
})

describe('buildAskAiSystemPrompts main language', () => {
  it("answers in the workspace's main language when the question's language cannot be told", () => {
    const joined = buildAskAiSystemPrompts([article('article_1')], 'de').join('\n')
    expect(joined).toContain('Reply in the same language as the question.')
    expect(joined).toContain("reply in German, the workspace's main language")
  })
})

describe('synthesizeAnswer', () => {
  it('throws AskAiNotConfiguredError when no chat model is set', async () => {
    mockConfig.aiChatModel = undefined
    await expect(
      synthesizeAnswer({ query: 'q', articles: [article('article_1')] })
    ).rejects.toBeInstanceOf(AskAiNotConfiguredError)
  })

  it('returns the validated answer and streams answer deltas', async () => {
    const object = {
      kind: 'grounded',
      answer: 'Use the invite button.',
      sources: [{ articleId: 'article_1' }],
    }
    mockChat.mockReturnValueOnce(chunkStream(completeRun(object, JSON.stringify(object))))

    const deltas: string[] = []
    const result = await synthesizeAnswer({
      query: 'how to invite?',
      articles: [article('article_1')],
      onAnswerDelta: (d) => deltas.push(d),
    })

    expect(result).toEqual(object)
    expect(deltas.join('')).toBe('Use the invite button.')
  })

  it('returns a graceful no_answer when the model declares a miss', async () => {
    const object = {
      kind: 'no_answer',
      answer: "I couldn't find anything about dark mode. Try rephrasing or contact the team.",
      sources: [],
    }
    mockChat.mockReturnValueOnce(chunkStream(completeRun(object, JSON.stringify(object))))

    const result = await synthesizeAnswer({
      query: 'how do I enable dark mode?',
      articles: [article('article_1')],
    })

    expect(result).toEqual(object)
  })

  it('salvages a well-formed answer from raw text when no structured object arrives', async () => {
    // Provider streamed valid-but-fenced JSON and never emitted the structured
    // completion event: jsonrepair should recover it rather than failing.
    const raw =
      '```json\n{"kind":"grounded","answer":"Click save [1]","sources":[{"articleId":"article_1"}]}\n```'
    mockChat.mockReturnValueOnce(
      chunkStream([
        { type: 'TEXT_MESSAGE_CONTENT', delta: raw },
        { type: 'RUN_FINISHED', usage: undefined },
      ])
    )

    const result = await synthesizeAnswer({ query: 'q', articles: [article('article_1')] })
    expect(result).toEqual({
      kind: 'grounded',
      answer: 'Click save [1]',
      sources: [{ articleId: 'article_1' }],
    })
    expect(mockChat).toHaveBeenCalledTimes(1)
  })

  it('drops cited ids that were not retrieved and dedupes', async () => {
    const object = {
      kind: 'grounded',
      answer: 'Answer.',
      sources: [
        { articleId: 'article_1' },
        { articleId: 'kb_article_HALLUCINATED' },
        { articleId: 'article_1' },
      ],
    }
    mockChat.mockReturnValueOnce(chunkStream(completeRun(object, JSON.stringify(object))))

    const result = await synthesizeAnswer({
      query: 'q',
      articles: [article('article_1'), article('article_2')],
    })

    expect(result.kind).toBe('grounded')
    expect(result.sources).toEqual([{ articleId: 'article_1' }])
  })

  it('demotes a grounded answer with no surviving citations to a safe miss', async () => {
    // Model claimed a grounded answer but cited nothing retrievable: the prose
    // may be fabricated, so we discard it for the canned miss fallback.
    const object = {
      kind: 'grounded',
      answer: 'A confident but uncited claim.',
      sources: [{ articleId: 'nope' }],
    }
    mockChat.mockReturnValueOnce(chunkStream(completeRun(object, JSON.stringify(object))))

    const result = await synthesizeAnswer({ query: 'q', articles: [article('article_1')] })

    expect(result).toEqual({ kind: 'no_answer', answer: ASK_AI_MISS_FALLBACK, sources: [] })
  })

  it('repairs a one-character typo in a retrieved TypeID', async () => {
    const realId = 'kb_article_01m1cxgr9qf22rxt2vwk5jrchg'
    const mistyped = 'kb_article_01m1cxgr9qf22rxtv2wk5jrchg'
    const object = {
      kind: 'grounded',
      answer: 'Quackback collects feedback [1].',
      sources: [{ articleId: mistyped }],
    }
    mockChat.mockReturnValueOnce(chunkStream(completeRun(object, JSON.stringify(object))))

    const result = await synthesizeAnswer({ query: 'q', articles: [article(realId)] })

    expect(result).toEqual({
      kind: 'grounded',
      answer: 'Quackback collects feedback [1].',
      sources: [{ articleId: realId }],
    })
  })

  it.each(['[2]', '[ 2]', '[2 ]', '[2\n]'])(
    'uses prose citations and ignores the definition for %s',
    async (label) => {
      const object = {
        kind: 'grounded',
        answer: 'Set `rows[1]` to zero [2].\n\n' + label + ': https://example.invalid/source',
        sources: [],
      }
      mockChat.mockReturnValueOnce(chunkStream(completeRun(object, JSON.stringify(object))))
      const result = await synthesizeAnswer({ query: 'q', articles: [article('a'), article('b')] })
      expect(result).toEqual({
        kind: 'grounded',
        answer: 'Set `rows[1]` to zero [1].',
        sources: [{ articleId: 'b' }],
      })
    }
  )

  it.each(['[1]: /page', '[1] [2]\n\n[1]: /page'])(
    'rejects an answer made of references alone (%s)',
    async (answer) => {
      const object = { kind: 'grounded', answer, sources: [{ articleId: '1' }] }
      mockChat.mockReturnValueOnce(chunkStream(completeRun(object, JSON.stringify(object))))
      expect(await synthesizeAnswer({ query: 'q', articles: [article('a')] })).toEqual({
        kind: 'no_answer',
        answer: ASK_AI_MISS_FALLBACK,
        sources: [],
      })
    }
  )

  it('removes stray source numbers from a miss without changing code', async () => {
    const object = {
      kind: 'no_answer',
      answer: 'I could not verify `[1]` [1].\n\n[1]: /page',
      sources: [],
    }
    mockChat.mockReturnValueOnce(chunkStream(completeRun(object, JSON.stringify(object))))
    expect(await synthesizeAnswer({ query: 'q', articles: [article('a')] })).toEqual({
      kind: 'no_answer',
      answer: 'I could not verify `[1]`.',
      sources: [],
    })
  })

  it('maps a stuffed source number onto the matching article id and relinks [n]', async () => {
    const object = {
      kind: 'grounded',
      answer: 'Click save [2].',
      sources: [{ articleId: '2' }],
    }
    mockChat.mockReturnValueOnce(chunkStream(completeRun(object, JSON.stringify(object))))

    const result = await synthesizeAnswer({
      query: 'q',
      articles: [article('article_1'), article('article_2')],
    })

    expect(result).toEqual({
      kind: 'grounded',
      answer: 'Click save [1].',
      sources: [{ articleId: 'article_2' }],
    })
  })

  it('recovers citations from stuffed [n] markers when the TypeID is too garbled to fuzzy-match', async () => {
    const realId = 'kb_article_01m1cxgr9qf22rxt2vwk5jrchg'
    const garbled = 'kb_article_01m1cxgr1qf22rxv2wk5jrchg'
    const object = {
      kind: 'grounded',
      answer: 'Quackback collects feedback [1].',
      sources: [{ articleId: garbled }],
    }
    mockChat.mockReturnValueOnce(chunkStream(completeRun(object, JSON.stringify(object))))

    const result = await synthesizeAnswer({ query: 'q', articles: [article(realId)] })

    expect(result).toEqual({
      kind: 'grounded',
      answer: 'Quackback collects feedback [1].',
      sources: [{ articleId: realId }],
    })
  })

  it('relinks stuffed [1] [4] onto the surviving two-source list', async () => {
    const ids = ['kb_article_a', 'kb_article_b', 'kb_article_c', 'kb_article_d', 'kb_article_e']
    const object = {
      kind: 'grounded',
      answer: 'It is a feedback tool [1] you can self-host [4].',
      sources: [{ articleId: 'nope' }],
    }
    mockChat.mockReturnValueOnce(chunkStream(completeRun(object, JSON.stringify(object))))

    const result = await synthesizeAnswer({
      query: 'q',
      articles: ids.map((id) => article(id)),
    })

    expect(result).toEqual({
      kind: 'grounded',
      answer: 'It is a feedback tool [1] you can self-host [2].',
      sources: [{ articleId: 'kb_article_a' }, { articleId: 'kb_article_d' }],
    })
  })

  it('does not repair when two retrieved ids are equally close', async () => {
    const object = {
      kind: 'grounded',
      answer: 'A claim.',
      sources: [{ articleId: 'kb_article_x3' }],
    }
    mockChat.mockReturnValueOnce(chunkStream(completeRun(object, JSON.stringify(object))))

    const result = await synthesizeAnswer({
      query: 'q',
      articles: [article('kb_article_x1'), article('kb_article_x2')],
    })

    expect(result).toEqual({ kind: 'no_answer', answer: ASK_AI_MISS_FALLBACK, sources: [] })
  })

  it('passes numbered sources and the user query to chat()', async () => {
    const object = {
      kind: 'grounded',
      answer: 'A. [1]',
      sources: [{ articleId: 'article_1' }],
    }
    mockChat.mockReturnValueOnce(chunkStream(completeRun(object, JSON.stringify(object))))

    await synthesizeAnswer({ query: 'my question', articles: [article('article_1')] })

    const call = mockChat.mock.calls[0][0] as {
      messages: Array<{ role: string; content: string }>
      systemPrompts: string[]
    }
    expect(call.messages).toEqual([{ role: 'user', content: 'my question' }])
    expect(call.systemPrompts.join('\n')).toContain('[1]')
  })

  it('retries once when the stream yields no validated object', async () => {
    const object = {
      kind: 'grounded',
      answer: 'Second try.',
      sources: [{ articleId: 'article_1' }],
    }
    mockChat
      .mockReturnValueOnce(chunkStream([{ type: 'RUN_FINISHED', usage: undefined }]))
      .mockReturnValueOnce(chunkStream(completeRun(object, JSON.stringify(object))))

    const result = await synthesizeAnswer({ query: 'q', articles: [article('article_1')] })
    expect(result.answer).toBe('Second try.')
    expect(mockChat).toHaveBeenCalledTimes(2)
  })

  it('fails after the retry also yields nothing', async () => {
    mockChat
      .mockReturnValueOnce(chunkStream([{ type: 'RUN_FINISHED' }]))
      .mockReturnValueOnce(chunkStream([{ type: 'RUN_FINISHED' }]))

    await expect(
      synthesizeAnswer({ query: 'q', articles: [article('article_1')] })
    ).rejects.toThrow()
    expect(mockChat).toHaveBeenCalledTimes(2)
  })

  it('surfaces RUN_ERROR as a failure', async () => {
    // Fresh stream per attempt: both attempts fail with the provider error.
    mockChat.mockImplementation(() =>
      chunkStream([{ type: 'RUN_ERROR', message: 'provider exploded' }])
    )
    await expect(
      synthesizeAnswer({ query: 'q', articles: [article('article_1')] })
    ).rejects.toThrow(/provider exploded/)
    expect(lines.join()).toContain('ask ai attempt failed')
    expect(lines.join()).not.toContain('provider exploded')
  })

  it('forwards a caller abort to the chat abort controller mid-run', async () => {
    const abort = new AbortController()
    let observedDuringRun: boolean | undefined
    const object = { kind: 'no_answer', answer: 'A.', sources: [] }
    mockChat.mockImplementationOnce((opts: { abortController: AbortController }) =>
      (async function* () {
        yield { type: 'TEXT_MESSAGE_CONTENT', delta: '{"answer": "A' }
        abort.abort()
        observedDuringRun = opts.abortController.signal.aborted
        yield {
          type: 'CUSTOM',
          name: 'structured-output.complete',
          value: { object, raw: JSON.stringify(object) },
        }
      })()
    )

    await synthesizeAnswer({
      query: 'q',
      articles: [article('article_1')],
      signal: abort.signal,
    })

    expect(observedDuringRun).toBe(true)
  })

  it('logs usage with the retrieved article ids in metadata', async () => {
    const object = { kind: 'no_answer', answer: 'A.', sources: [] }
    mockChat.mockReturnValueOnce(chunkStream(completeRun(object, JSON.stringify(object))))

    await synthesizeAnswer({ query: 'q', articles: [article('article_1')] })

    const [params] = mockWithUsageLogging.mock.calls[0]
    expect(params).toMatchObject({
      pipelineStep: 'help_center_answers',
      callType: 'chat_completion',
      model: 'test-model',
      metadata: { kbArticleIds: ['article_1'] },
    })
  })
})
