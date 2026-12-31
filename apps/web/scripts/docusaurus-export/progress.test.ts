import { afterEach, describe, expect, test, vi } from 'vitest'
import { collect } from './collect'
import { exportCommand } from './index'
import { startProgress } from './progress'

const root = 'https://docs.example.org/guide/'
function sink(isTTY: boolean, columns = 90) {
  const chunks: string[] = []
  const stream = {
    isTTY,
    columns,
    write: (text: string | Uint8Array) => {
      chunks.push(String(text))
      return true
    },
  }
  return { stream, output: () => chunks.join('') }
}

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe('export progress', () => {
  test('updates elapsed time while a request is outstanding and closes the terminal line', () => {
    vi.stubEnv('TERM', 'xterm')
    vi.useFakeTimers()
    const { stream, output } = sink(true)
    const p = startProgress(undefined, stream)!
    p.report({ stage: 'reading', processed: 0, total: 12 })
    vi.advanceTimersByTime(3100)
    expect(output()).toContain('0/12 (0%) · 3s elapsed')
    p.report({ stage: 'reading', processed: 12, total: 12 })
    p.stop()
    expect(output()).toContain('12/12 (100%)')
    expect(output()).toMatch(/\n$/)
    expect(vi.getTimerCount()).toBe(0)
  })
  test('estimates the remaining read time from processed paths, excluding discovery', () => {
    vi.stubEnv('TERM', 'xterm')
    vi.useFakeTimers()
    const { stream, output } = sink(true)
    const p = startProgress(undefined, stream)!
    p.report({ stage: 'sitemap' })
    vi.advanceTimersByTime(17000)
    p.report({ stage: 'reading', processed: 0, total: 75 })
    vi.advanceTimersByTime(4900)
    p.report({ stage: 'reading', processed: 5, total: 75 })
    expect(output()).not.toContain('left to read')
    vi.advanceTimersByTime(100)
    expect(output()).toContain('5/75 (6%) · 22s elapsed · ~1m 10s left to read')
    p.report({ stage: 'reading', processed: 75, total: 75 })
    p.stop()
    expect(output().split('\r').at(-1)).not.toContain('left to read')
  })
  test('fits a narrow terminal and honors opt-out even when interactive', () => {
    vi.stubEnv('TERM', 'xterm')
    const { stream, output } = sink(true, 25)
    expect(startProgress(false, stream)).toBeUndefined()
    const p = startProgress(true, stream)!
    p.report({ stage: 'reading', processed: 1, total: 490 })
    p.stop()
    expect(output().replace('\r\x1b[2K', '').trimEnd().length).toBeLessThan(25)
    expect(output()).toContain('1/490')
  })
  test('stays quiet in scripts unless requested and rate-limits plain progress lines', () => {
    vi.useFakeTimers()
    const { stream, output } = sink(false)
    expect(startProgress(undefined, stream)).toBeUndefined()
    const p = startProgress(true, stream)!
    p.report({ stage: 'reading', processed: 0, total: 200 })
    for (let i = 1; i <= 150; i++) {
      p.report({ stage: 'reading', processed: i, total: 200 })
      vi.advanceTimersByTime(100)
    }
    p.report({ stage: 'reading', processed: 200, total: 200 })
    p.stop()
    expect(output().trim().split('\n')).toHaveLength(3)
    expect(output()).toContain('150/200 (75%)')
    expect(output()).not.toMatch(/\r|\x1b/)
  })
  test('counts skipped and failing paths and never passes paths or page data to the reporter', async () => {
    const events: unknown[] = []
    await collect(
      root,
      async (uri) => {
        const path = new URL(uri).pathname
        if (path === '/robots.txt') return new Response('User-agent: *\nDisallow: /guide/private\n')
        if (path === '/sitemap.xml')
          return new Response(
            '<urlset>' +
              ['private', 'next/page', 'missing', 'visible']
                .map((p) => '<url><loc>' + root + p + '</loc></url>')
                .join('') +
              '</urlset>',
            { headers: { 'content-type': 'application/xml' } }
          )
        return new Response('Confidential test document', {
          status: path.endsWith('missing') ? 404 : 200,
          headers: { 'content-type': 'text/html' },
        })
      },
      async () => {},
      (v) => events.push(v)
    )
    expect(events).toEqual([
      { stage: 'robots' },
      { stage: 'sitemap' },
      ...[0, 1, 2, 3, 4].map((processed) => ({ stage: 'reading', total: 4, processed })),
    ])
  })
  test('leaves stdout JSON identical and warnings unchanged', async () => {
    const err = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
    const load = async () => ({
      root: new URL(root),
      listed: 1,
      excluded: 0,
      pages: [{ path: '/guide/hidden', issue: 'robots' }],
    })
    const quiet = await exportCommand(['--no-progress'], async () => root, load)
    expect(err).not.toHaveBeenCalled()
    const verbose = await exportCommand(['--progress'], async () => root, load)
    expect(verbose).toEqual(quiet)
    expect(JSON.parse(verbose.output).skipped).toBe(1)
    const lines = err.mock.calls.map((args) => args[0]).join('')
    expect(lines).toContain('Converting and checking')
    expect(lines).toContain('Export complete')
    expect(lines).not.toMatch(/example|hidden|guide/)
  })
  test('cleans up after a failed request and rejects conflicting flags before fetching', async () => {
    vi.useFakeTimers()
    vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
    const load = vi.fn(async () => {
      throw Error('blocked')
    })
    await expect(
      exportCommand(['--no-progress', '--progress'], async () => root, load)
    ).rejects.toThrow('usage')
    expect(load).not.toHaveBeenCalled()
    await expect(exportCommand(['--progress'], async () => root, load)).rejects.toThrow('blocked')
    expect(vi.getTimerCount()).toBe(0)
  })
})
