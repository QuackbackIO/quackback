// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, renderHook } from '@testing-library/react'
import { useKbSearch } from '../use-kb-search'

const article = (title: string) => ({
  id: title,
  urlId: 10,
  slug: title,
  title,
  content: '',
  category: { id: 'faq', name: 'FAQ', slug: 'faq' },
})
const reply = (title: string) => Response.json({ data: { articles: [article(title)] } })
const search = vi.fn<typeof fetch>()

function setup() {
  const onResults = vi.fn()
  const initialProps = { query: 'billing', locale: 'en', limit: 6, sessionVersion: 0 }
  const hook = renderHook((props) => useKbSearch({ ...props, onResults }), { initialProps })
  return {
    ...hook,
    onResults,
    change: (props: Partial<typeof initialProps>) => hook.rerender({ ...initialProps, ...props }),
  }
}

async function debounce() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(300)
  })
}

beforeEach(() => {
  vi.useFakeTimers()
  search.mockReset()
  vi.stubGlobal('fetch', search)
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('help article search', () => {
  it('keeps the cached result when a slower lookup finishes last', async () => {
    const older = Promise.withResolvers<Response>()
    search.mockResolvedValueOnce(reply('billing')).mockReturnValueOnce(older.promise)
    const { result, change, onResults } = setup()
    await debounce()
    expect(result.current.results).toEqual([article('billing')])
    change({ query: 'older' })
    await debounce()
    change({ query: 'billing' })
    await debounce()
    expect(onResults).toHaveBeenCalledTimes(2)
    await act(async () => older.resolve(reply('older')))
    expect(result.current.results).toEqual([article('billing')])
    expect(onResults).toHaveBeenCalledTimes(2)
    expect(search).toHaveBeenCalledTimes(2)
    expect(result.current.isSearching).toBe(false)
  })

  it('does not reopen a cleared search when the previous request completes', async () => {
    const older = Promise.withResolvers<Response>()
    search.mockReturnValueOnce(older.promise)
    const { result, change, onResults } = setup()
    await debounce()
    change({ query: '   ' })
    await debounce()
    await act(async () => older.resolve(reply('billing')))
    expect(onResults).not.toHaveBeenCalled()
    expect(result.current.results).toEqual([])
    expect(result.current.isSearching).toBe(false)
    expect(search).toHaveBeenCalledTimes(1)
  })

  it('keeps the next search pending if the previous body finishes parsing', async () => {
    const body = Promise.withResolvers<unknown>()
    const older = reply('billing')
    vi.spyOn(older, 'json').mockReturnValue(body.promise)
    const next = Promise.withResolvers<Response>()
    search.mockResolvedValueOnce(older).mockReturnValueOnce(next.promise)
    const { result, change, onResults } = setup()
    await debounce()
    expect(older.json).toHaveBeenCalledTimes(1)
    change({ locale: 'de' })
    await debounce()
    await act(async () => body.resolve({ data: { articles: [article('billing')] } }))
    expect(result.current.isSearching).toBe(true)
    expect(onResults).not.toHaveBeenCalled()
    await act(async () => next.resolve(reply('Rechnungen')))
    expect(result.current.results).toEqual([article('Rechnungen')])
    expect(result.current.isSearching).toBe(false)
  })

  it.each([new Response('', { status: 503 }), new Error('Offline')])(
    'drops unrelated hits when the next lookup fails (%#)',
    async (failure) => {
      search.mockResolvedValueOnce(reply('billing'))
      if (failure instanceof Error) search.mockRejectedValueOnce(failure)
      else search.mockResolvedValueOnce(failure)
      const { result, change, onResults } = setup()
      await debounce()
      change({ query: 'upgrades' })
      await debounce()
      expect(result.current.isSearching).toBe(false)
      expect(result.current.results).toEqual([])
      expect(onResults).toHaveBeenCalledTimes(1)
    }
  )

  it('cancels an in-flight lookup on unmount', async () => {
    const older = Promise.withResolvers<Response>()
    search.mockReturnValueOnce(older.promise)
    const { unmount, onResults } = setup()
    await debounce()
    unmount()
    await act(async () => older.resolve(reply('billing')))
    expect(search.mock.calls[0]![1]?.signal?.aborted).toBe(true)
    expect(onResults).not.toHaveBeenCalled()
  })

  it('caches each requested result limit separately and clears the cache on session changes', async () => {
    search
      .mockResolvedValueOnce(reply('short list'))
      .mockResolvedValueOnce(reply('long list'))
      .mockResolvedValueOnce(reply('new list'))
    const { result, change } = setup()
    await debounce()
    change({ limit: 10 })
    await debounce()
    expect(result.current.results).toEqual([article('long list')])
    change({ limit: 10, sessionVersion: 1 })
    expect(result.current.results).toEqual([])
    await debounce()
    expect(result.current.results).toEqual([article('new list')])
  })
})
