import { describe, expect, test } from 'vitest'
import { getSchema } from '@tiptap/core'
import StarterKit from '@tiptap/starter-kit'
import { markdownToTiptapJson } from '../../src/lib/server/markdown-tiptap'
import { readFile, stat, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { exportCommand } from './index'
import { preflight } from './preflight'
import { digest, extract, Review } from './article'
import { collect, type Snapshot } from './collect'
import { convert, save } from './convert'

const prefix = 'https://guides.example.org'
const root = new URL('/guide/', prefix)
const url = new URL('start', root)
const opts = { locale: 'en', linkMedia: false }
const doc = (content: string, title = 'Getting started') =>
  `<!doctype html><html lang="en"><body><header>Top</header><nav>Other pages</nav><main><article><div class="theme-doc-markdown markdown"><header><h1>${title}</h1></header>${content}</div></article></main><footer>Other content</footer><script>throw new Error()</script></body></html>`
const fixture = (): Snapshot => ({
  root,
  listed: 4,
  excluded: 0,
  pages: [
    {
      path: url.pathname,
      html: doc(
        '<p>Read <a href="finish/#custom">this</a> or <a href="./finish#gone">that</a>.</p><p><a href="/guide/later">Later</a> and <a href="https://example.com/">about us</a>.</p>'
      ),
    },
    {
      path: '/guide/finish',
      html: doc(
        '<h2 id="custom">Try <code>this</code><a class="hash-link">#</a></h2><p><a href="start">Again</a></p>',
        'Finishing'
      ),
    },
    { path: '/guide/later', issue: 'robots' },
    { path: '/guide/index', html: '<html lang="en"><h1>Landing page</h1></html>' },
  ],
})
describe('static markup', () => {
  test('only includes the article, keeps title outside body and escapes literal Markdown', () => {
    const page = extract(
      doc(
        '<p>Use &lt;label&gt; [x] &amp; **customer** <strong>bold</strong></p><p hidden>toggle</p><ul><li>First</li><li>Second</li></ul>'
      ),
      url,
      opts
    )
    expect(page.title).toBe('Getting started')
    expect(page.body).toContain('Use \\<label\\> \\[x\\] & \\*\\*customer\\*\\* **bold**')
    expect(page.body).toContain('- First\n- Second')
    expect(page.body).not.toMatch(/Getting|Top|Other|throw|toggle/)
  })
  test('preserves Prism tokens, indentation, literal fences, and code that looks like a link', () => {
    const text = 'let a = 1\n  [a](test)\n```'
    const page = extract(
      doc(
        '<div class="language-js"><pre><code><span>let a = 1<br></span><span>  [a](test)<br></span><span>```<br></span></code></pre><button aria-label="Copy code to clipboard"></button></div>'
      ),
      url,
      opts
    )
    expect(page.code).toEqual([digest(text)])
    expect(page.body).toEqual('````js\n' + text + '\n````')
    expect(page.references).toHaveLength(0)
  })
  test('retains simple tables, quote text, inline code with backticks and expanded details', () => {
    const page = extract(
      doc(
        '<details><summary>Examples</summary><blockquote><p>Try <code>a`b</code></p></blockquote></details><table><tr><th>Name</th><th>Value</th></tr><tr><td>a | b</td><td>2</td></tr></table>'
      ),
      url,
      opts
    )
    expect(page.tables).toBe(1)
    expect(page.disclosures).toBe(1)
    expect(page.body).toContain('**Examples**')
    expect(page.body).toContain('> Try ``a`b``')
    expect(page.body).toContain('| Name | Value |\n| --- | --- |\n| a \\| b | 2 |')
  })
  test('represents consecutive table line breaks with a single separator', () => {
    const page = extract(
      doc('<table><tr><th>Word</th></tr><tr><td>First<br>  <br>Second | Third</td></tr></table>'),
      url,
      opts
    )
    expect(page.body).toContain('| First · Second \\| Third |')
  })
  test('requires an explicit choice before representing media by links', () => {
    const snapshot: Snapshot = {
      root,
      listed: 1,
      excluded: 0,
      pages: [
        {
          path: url.pathname,
          html: doc(
            '<p>Read the guide</p><img alt="View" src="../picture.png"><video><source src="/demo.mp4"></video>'
          ),
        },
      ],
    }
    expect(convert(snapshot, opts).stats.reasons).toEqual({ media: 1 })
    const changed = convert(snapshot, { ...opts, linkMedia: true })
    expect(changed.stats.media).toBe(2)
    expect(changed.documents[0]!.record.media).toEqual([
      prefix + '/picture.png',
      prefix + '/demo.mp4',
    ])
    expect(changed.documents[0]!.markdown).toContain('[Image · View](' + prefix + '/picture.png)')
  })
  test.each([
    ['interactive', '<div role="tabpanel">Only one tab</div>'],
    ['interactive', '<form></form>'],
    ['control', '<button>calculate</button>'],
    ['redirect_or_login', '<base href="https://example.org/">'],
    ['redirect_or_login', '<input type="password">'],
    ['complex_table', '<table><tr><th colspan="2">All</th></tr></table>'],
    ['title', '<h1>Another page</h1>'],
    ['link', '<a href="mailto:contact@example.org?subject=hi">email</a>'],
    ['link', '<a href="data:text/plain,test">file</a>'],
    ['link', '<a href="https://user@example.org/">user</a>'],
    ['empty_article', '<p></p>'],
    ['unknown_element', '<custom-element>custom</custom-element>'],
  ])('reports %s on %s', (reason, body) => {
    expect(() => extract(doc(body), url, opts)).toThrow(reason)
  })
  test('does not merge another locale into this selection', () => {
    expect(() => extract(doc('Start'), url, { ...opts, locale: 'fr' })).toThrow('locale')
  })
})
describe('references and output', () => {
  test('maps only available anchors and articles, recording other links for review', () => {
    const site = fixture()
    const out = convert(site, opts)
    expect(out.stats).toMatchObject({
      articles: 2,
      links: 2,
      retained: 2,
      external: 1,
      skipped: 2,
      reasons: { robots: 1, not_documentation: 1 },
    })
    const [a, b] = out.documents
    expect(a!.record.links).toEqual([{ file: b!.record.file, anchor: 'try-this' }])
    expect(a!.markdown).toContain('[this](' + b!.record.file + '#try-this)')
    expect(a!.record.retained).toEqual([prefix + '/guide/finish#gone', prefix + '/guide/later'])
    expect(b!.markdown).toContain('[Again](' + a!.record.file + ')')
    site.pages.reverse()
    expect(convert(site, opts).documents[1]!.record.file).toBe(a!.record.file)
  })
  test('saves into a fresh directory with restricted permissions and never overwrites', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'qb-guide-'))
    try {
      const out = convert(fixture(), opts)
      const folder = join(dir, 'new')
      await save(folder, out)
      const path = join(folder, 'articles', out.documents[0]!.record.file)
      expect(await readFile(path, 'utf8')).toBe(out.documents[0]!.markdown)
      expect(JSON.parse(await readFile(join(folder, 'review.json'), 'utf8'))).toEqual(out.review)
      if (process.platform !== 'win32') {
        expect((await stat(folder)).mode & 0o077).toBe(0)
        expect((await stat(path)).mode & 0o077).toBe(0)
        expect((await stat(join(folder, 'review.json'))).mode & 0o077).toBe(0)
      }
      await expect(save(folder, out)).rejects.toThrow('EEXIST')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})

describe('bounded sitemap reads', () => {
  const res = (value: string, type: string, status = 200) =>
    new Response(value, { status, headers: { 'content-type': type } })
  const sitemap = (urls: string[]) =>
    res(
      '<urlset>' + urls.map((s) => '<url><loc>' + s + '</loc></url>').join('') + '</urlset>',
      'application/xml'
    )
  const empty = async () => {}
  test('honors scope, robots and crawl delay and never follows links, media or redirects', async () => {
    const requests: string[] = []
    const delays: number[] = []
    const paths = [
      '/start',
      '/start',
      '/v2/doc',
      '/next/doc',
      '/private',
      '/gone',
      '/forward',
      '/a?b',
      '/first#fragment',
    ]
    const data = await collect(
      root.href,
      async (uri) => {
        const path = new URL(uri).pathname
        requests.push(path)
        if (path === '/robots.txt')
          return res('User-agent: *\nDisallow: /guide/private\nCrawl-delay: 3\n', 'text/plain')
        if (path === '/sitemap.xml')
          return sitemap([
            ...paths.map((s) => prefix + '/guide' + s),
            prefix + '/elsewhere',
            'https://external.example.com/file',
          ])
        if (path === '/guide/forward')
          return new Response(null, { status: 302, headers: { location: prefix + '/elsewhere' } })
        if (path === '/guide/gone') return res('', 'text/plain', 404)
        return res(
          doc('<a href="/unlisted">Extra</a><img src="image.svg">'),
          'text/html; charset=UTF-8'
        )
      },
      async (d) => {
        delays.push(d)
      }
    )
    expect(requests).toEqual([
      '/robots.txt',
      '/sitemap.xml',
      '/guide/start',
      '/guide/gone',
      '/guide/forward',
    ])
    expect(delays[1]).toBeGreaterThan(2000)
    expect(data.excluded).toBe(4)
    expect(data.pages.map((p) => p.issue)).toEqual([
      undefined,
      'version',
      'version',
      'robots',
      'http',
      'http',
    ])
  })
  test('stops before reading anything if the root is invalid', async () => {
    let n = 0
    await expect(
      collect(
        'http://guides.example.org',
        async () => {
          n++
          return new Response()
        },
        empty
      )
    ).rejects.toThrow(Review)
    expect(n).toBe(0)
  })
  test('does not read a disallowed sitemap', async () => {
    let n = 0
    await expect(
      collect(
        root.href,
        async () => {
          n++
          return res('User-agent: *\nDisallow: /sitemap.xml', 'text/plain')
        },
        empty
      )
    ).rejects.toThrow('robots')
    expect(n).toBe(1)
  })
  test('rejects a large sitemap instead of silently truncating', async () => {
    let n = 0
    await expect(
      collect(
        root.href,
        async () => {
          n++
          if (n === 1) return res('', 'text/plain', 404)
          return sitemap(Array.from({ length: 501 }, (_, i) => root.href + i))
        },
        empty
      )
    ).rejects.toThrow('scope')
    expect(n).toBe(2)
  })
  test.each([401, 403, 429, 500, 503])('stops on HTTP %i without retry', async (status) => {
    let n = 0
    await expect(
      collect(
        root.href,
        async () => {
          n++
          return res('', 'text/plain', status)
        },
        empty
      )
    ).rejects.toThrow('site_unavailable')
    expect(n).toBe(1)
  })
  test('checks media type and byte limit even for successful responses', async () => {
    await expect(collect(root.href, async () => res('oops', 'text/html'), empty)).rejects.toThrow(
      'content_type'
    )
    await expect(
      collect(root.href, async () => res('x'.repeat(1024 * 1024 + 1), 'text/plain'), empty)
    ).rejects.toThrow('byte_limit')
  })
})

describe('editor compatibility', () => {
  test('keeps code out of list indentation and retains every tab in the fence', () => {
    const item =
      '<li><p>Sample</p><pre><code>if (ok) {\n\tconsole.log(1)\n}\n</code></pre><p>Then run</p></li>'
    const article = extract(doc('<ol start="3">' + item + '<li>Done</li></ol>'), url, opts)
    expect(article.body).toContain('3\\. Sample')
    expect(article.body).toContain('4\\. Done')
    expect(article.body).toContain('\n\n```\nif (ok) {\n\tconsole.log(1)\n}\n```\n')
    expect(article.unwrappedLists).toBe(1)
  })
  test('reports and visibly separates multiline table cells with inline code inside details', () => {
    const section =
      '<table><tr><th>Versions</th></tr><tr><td><details><summary>Example</summary><div><p>Use <code>one|two<br>three</code></p></div></details></td></tr></table>'
    const page = extract(doc(section), url, opts)
    expect(page.tables).toBe(1)
    expect(page.disclosures).toBe(1)
    expect(page.flattenedCells).toBe(1)
    expect(page.body).toContain('| **Example** · • Use `one\\|two` · `three` |')
  })
  test('keeps the source link for unverified slugs and limits heading depth', () => {
    const site = fixture()
    site.pages[1]!.html = doc('<h4 id="custom">Rate/limits</h4><p>Details here</p>')
    const out = convert(site, opts)
    expect(out.documents[1]!.markdown).toContain('### Rate/limits')
    expect(out.documents[0]!.record.retained).toContain(prefix + '/guide/finish/#custom')
  })
  test('never emits embedded data, only an explicitly requested alternative description', () => {
    const html = doc('<img src="data:image/png;base64,AAAA" alt="Toolbar">')
    expect(() => extract(html, url, { ...opts, linkMedia: true })).toThrow('embedded_image')
    const page = extract(html, url, { ...opts, describeEmbeddedImages: true })
    expect(page.body).toBe('**Embedded image omitted** · Toolbar')
    expect(page.descriptions).toBe(1)
    expect(() =>
      extract(doc('<img src="data:image/png;base64,AAAA">'), url, {
        ...opts,
        describeEmbeddedImages: true,
      })
    ).toThrow('embedded_image')
  })
  test('does not mistake a text button for a decorative copy icon', () => {
    expect(() =>
      extract(doc('<button aria-label="Copy"><b>Action</b></button>'), url, opts)
    ).toThrow('control')
    expect(
      extract(
        doc(
          '<button aria-label="Copy text"><svg><title>Copy</title></svg></button><p>Keep this</p>'
        ),
        url,
        opts
      ).body
    ).toBe('Keep this')
  })
})

describe('editor readback before saving', () => {
  const source = extract(
    doc(
      '<p>Read these two steps.</p><pre><code>a()\n\tb()</code></pre><table><tr><th>Name</th></tr><tr><td>Item</td></tr></table>'
    ),
    url,
    opts
  )
  test('detects changed indentation even when preview text looks the same', () => {
    expect(preflight(source, source.body, []).issue).toBeUndefined()
    expect(preflight(source, source.body.replaceAll('\t', '  '), []).issue).toBe('changed_code')
  })
  test('detects overwritten cells, omitted prose and missing links', () => {
    expect(preflight(source, source.body.replace('Item', 'Missing'), []).issue).toBe(
      'changed_table'
    )
    expect(preflight(source, source.body.replace('Read these', 'Read'), []).issue).toBe(
      'missing_text'
    )
    expect(preflight(source, source.body, ['other.md']).issue).toBe('missing_link')
  })
  test('checks rendered headings and reports depth changes and source locale', () => {
    const snapshot = fixture()
    snapshot.pages[1]!.html = doc('<h5 id="custom">Advanced topics</h5>\n<p>This is visible.</p>')
    const result = convert(snapshot, opts)
    expect(result.stats.loweredHeadings).toBe(1)
    expect(result.documents[0]?.markdown).toContain('#advanced-topics)')
    expect(result.documents[1]?.markdown).toContain('locale: "en"')
    expect(result.documents[1]?.markdown).not.toContain('\n\n\n')
  })
  test('does not put the source text or the HTML snapshot in private review metadata', () => {
    const result = convert(
      {
        ...fixture(),
        pages: [
          {
            path: url.pathname,
            html: doc('<p>Body sentinel</p><pre><code>code sentinel</code></pre>'),
          },
        ],
      },
      opts
    )
    expect(result.stats.articles).toBe(1)
    expect(JSON.stringify(result.review)).not.toMatch(/sentinel|<pre>|theme-doc-markdown/)
    expect(result.documents[0]?.markdown).toContain('Body sentinel')
  })
  test('does not treat a second interactive action as an icon', () => {
    expect(() =>
      extract(doc('<button aria-label="Copy"><span>Edit selection</span></button>'), url, opts)
    ).toThrow('control')
  })
})

describe('inline formatting in the article editor', () => {
  function formatted(content: string): Snapshot {
    return { root, listed: 1, excluded: 0, pages: [{ path: '/guide/first', html: doc(content) }] }
  }

  test('keeps a code label clickable and preserves standalone code over emphasis', () => {
    const data = convert(
      formatted(
        '<p><a href="https://example.com/"><code>my_label</code></a> and <b><code>fn()</code></b>, <em><code>two</code></em>.</p>'
      ),
      opts
    )
    expect(data.stats.simplifiedInlineCode).toBe(3)
    const output = data.documents[0]!
    expect(output.record.simplifiedInlineCode).toBe(3)
    const body = output.markdown.split('---\n\n')[1]!
    const parsed = markdownToTiptapJson(body)
    const schema = getSchema([StarterKit])
    expect(() => schema.nodeFromJSON(parsed).check()).not.toThrow()
    const json = schema.nodeFromJSON(parsed).toJSON()
    const nodes = json.content[0].content
    expect(nodes[0]).toMatchObject({
      text: 'my_label',
      marks: [{ type: 'link', attrs: { href: 'https://example.com/' } }],
    })
    expect(
      nodes.filter((n: { marks?: { type: string }[] }) => n.marks?.[0]?.type === 'code')
    ).toMatchObject([{ text: 'fn()' }, { text: 'two' }])
  })

  test('retains adjacent link text, local destinations, surrounding emphasis and fences', () => {
    const input = formatted(
      '<p><a href="/guide/step">See <code>x_y</code> here</a>. <strong>Try <code>x</code> next</strong>.</p><pre><code>**literal**</code></pre>'
    )
    input.pages.push({ path: '/guide/step', html: doc('<p>Continue.</p>', 'Step') })
    input.listed++
    const data = convert(input, opts)
    const [first, second] = data.documents
    expect(data.stats.simplifiedInlineCode).toBe(2)
    expect(first!.record.links).toEqual([{ file: second!.record.file, anchor: '' }])
    expect(first!.markdown).toContain('**Try** `x` **next**')
    expect(first!.markdown).toContain('**literal**')
    expect(first!.markdown).toContain(second!.record.file)
    expect(second!.record.simplifiedInlineCode).toBe(0)
  })

  test('preserves literal numbers around a lifted example, a real list and fenced lines', () => {
    const input = formatted(
      '<p>Use <a href="https://example.com/"><code>next_step</code></a>.</p>' +
        '<ol start="9"><li><p>Read this first.</p><pre><code>1. Keep this line.\n2. Keep me too.</code></pre></li>' +
        '<li>Keep going.</li></ol><p>Other steps</p><ol><li>Real list</li><li>Second</li></ol>'
    )
    const data = convert(input, opts)
    expect(data.review.skipped).toEqual([])
    expect(data.stats).toMatchObject({ unwrappedLists: 1, simplifiedInlineCode: 1, code: 1 })
    const body = data.documents[0]!.markdown.split('---\n\n')[1]!
    expect(body).toContain('9\\. Read this first.')
    expect(body).toContain('10\\. Keep going.')
    expect(body).toContain('1. Keep this line.\n2. Keep me too.')
    const editor = markdownToTiptapJson(body)
    const blocks = editor.content ?? []
    expect(blocks.map((b) => b.type)).toEqual([
      'paragraph',
      'paragraph',
      'codeBlock',
      'paragraph',
      'paragraph',
      'orderedList',
    ])
    expect(blocks.at(-1)?.content).toHaveLength(2)
    expect(blocks[0]?.content?.[1]).toMatchObject({
      text: 'next_step',
      marks: [{ type: 'link', attrs: { href: 'https://example.com/' } }],
    })
  })

  test.each(['[foo](bar)', '  x  '])(
    'skips a lossy rewrite of %j and preserves links to the original page',
    (label) => {
      const input = formatted(
        '<p><a href="https://example.com/"><code>' + label + '</code></a></p>'
      )
      input.pages.push({
        path: '/guide/other',
        html: doc('<p>See <a href="/guide/first">the example</a>.</p>', 'Other'),
      })
      input.listed++
      const data = convert(input, opts)
      expect(data.review.skipped).toEqual([{ path: '/guide/first', reason: 'changed_inline_code' }])
      expect(data.stats).toMatchObject({
        articles: 1,
        links: 0,
        retained: 1,
        simplifiedInlineCode: 0,
      })
      expect(data.documents[0]!.markdown).toContain('[the example](' + prefix + '/guide/first)')
    }
  )

  test('flags only changed articles for review and keeps their contents out of stdout', async () => {
    const result = await exportCommand(
      [],
      async () => root.href,
      async () => formatted('<p><strong><code>local_only</code></strong></p>')
    )
    expect(result.code).toBe(11)
    expect(JSON.parse(result.output)).toMatchObject({
      articles: 1,
      simplifiedInlineCode: 1,
      needsReview: true,
    })
    expect(result.output).not.toMatch(/local_only|example\.org/)
    const unchanged = convert(
      formatted('<p>Use <code>a*b</code> or <strong>bold</strong>.</p>'),
      opts
    )
    expect(unchanged.stats.simplifiedInlineCode).toBe(0)
    expect(unchanged.documents[0]!.markdown).toContain('Use `a*b` or **bold**.')
  })
})

describe('command', () => {
  test('reads standard input once and emits only counts by default', async () => {
    let inputs = 0,
      requests = 0
    const result = await exportCommand(
      [],
      async () => {
        inputs++
        return root.href + '\n'
      },
      async (v) => {
        expect(v).toBe(root.href)
        requests++
        return fixture()
      }
    )
    expect([inputs, requests]).toEqual([1, 1])
    expect(result.code).toBe(11)
    expect(JSON.parse(result.output)).toMatchObject({
      articles: 2,
      skipped: 2,
      needsReview: true,
      saved: false,
    })
    expect(JSON.stringify(result)).not.toMatch(
      /guides\.example|Getting started|\/guide|\.md|try-this/
    )
  })
  test('requires a new destination before reading any input', async () => {
    let n = 0
    await expect(
      exportCommand(['--out', tmpdir()], async () => {
        n++
        return root.href
      })
    ).rejects.toThrow('destination_exists')
    expect(n).toBe(0)
  })
  test('separates private files from stdout for a successful export', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'qb-docs-test-'))
    try {
      const dest = join(dir, 'result')
      const snapshot = {
        root,
        listed: 1,
        excluded: 0,
        pages: [{ path: url.pathname, html: doc('Example') }],
      }
      const result = await exportCommand(
        ['--out', dest],
        async () => root.href,
        async () => snapshot
      )
      expect(result.code).toBe(0)
      expect(JSON.parse(result.output)).toMatchObject({
        articles: 1,
        needsReview: false,
        saved: true,
      })
      expect(result.output).not.toMatch(/Getting started|guides\.example|\.md/)
      expect(JSON.parse(await readFile(join(dest, 'review.json'), 'utf8')).articles[0].title).toBe(
        'Getting started'
      )
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
  test('accepts no URL on the command line', async () => {
    await expect(exportCommand([root.href])).rejects.toThrow()
  })
})
