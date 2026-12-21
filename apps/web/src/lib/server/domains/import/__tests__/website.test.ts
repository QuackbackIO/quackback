import { describe, expect, it } from 'vitest'
import { crawlWebsite } from '../website/crawl'
import { pageFromHtml, sitemapLocations } from '../website/parse'
import { inScope, mayRead, siteRoot, type PageResponse, type SiteOptions } from '../website/scope'

const origin = 'https://docs.example.org'
const options: SiteOptions = {
  adapter: 'docusaurus',
  root: origin + '/docs/',
  deadline: Date.now() + 120000,
  locale: 'en',
}
const ok = (body: string) => ({ status: 200, body })
const page = (title: string, body = '<p>Welcome</p>') =>
  ok('<article><h1>' + title + '</h1>' + body + '</article>')
const sitemap = (paths: string[]) =>
  ok(
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' +
      paths.map((path) => '<url><loc>' + origin + path + '</loc></url>').join('') +
      '</urlset>'
  )
async function site(input: Record<string, PageResponse>, opts = options) {
  const calls: string[] = []
  const result = await crawlWebsite(opts, async (req) => {
    calls.push(req.path)
    return input[req.path] ?? { status: 404 }
  })
  return { ...result, calls }
}

describe('public documentation discovery', () => {
  it('restricts both page reads and redirects to an exact public host and path boundary', () => {
    const root = siteRoot(options.root)!
    expect(root.origin).toBe(origin)
    for (const bad of [
      'http://docs.example.org',
      'https://localhost',
      'https://127.0.0.1',
      'https://[::1]',
      'https://user@docs.example.org',
      origin + ':9000',
      origin + '/docs/../private',
      origin + '/a%2fb',
      origin + '/docs/?query=value',
      origin + '/docs/#a',
      origin + '//docs',
      origin + '/.env',
      origin + '/qb_privatevalue',
    ])
      expect(siteRoot(bad)).toBeNull()
    expect(inScope(root, '/docs')).toBe(true)
    expect(inScope(root, '/docs/v1.1/setup')).toBe(true)
    expect(inScope(root, '/docs-old')).toBe(false)
    expect(mayRead(root, { resource: 'robots', path: '/robots.txt' })).toBe(true)
    expect(mayRead(root, { resource: 'article', path: '/robots.txt' })).toBe(false)
    expect(mayRead(root, { resource: 'sitemap', path: '/something-else' })).toBe(false)
    expect(mayRead(root, { resource: 'article', path: '//elsewhere.org/docs' })).toBe(false)
  })
  it('uses one sitemap and follows navigation, internal links and in-scope redirects only once', async () => {
    const result = await site({
      '/robots.txt': ok('User-agent: *\nDisallow: /private'),
      '/sitemap.xml': sitemap(['/docs/', '/docs/old', '/elsewhere', '/docs/old']),
      '/docs/': ok(
        '<nav><a href="./extra">Extra</a><a href="/about">About</a></nav><article><h1>Home</h1><p><a href="./old">Next</a></p></article>'
      ),
      '/docs/old': { status: 301, location: 'new' },
      '/docs/extra': page('Extra'),
      '/docs/new': page('Guide', '<p><a href="./">Start over</a></p>'),
    })
    expect(result.calls).toEqual([
      '/robots.txt',
      '/sitemap.xml',
      '/docs/',
      '/docs/old',
      '/docs/extra',
      '/docs/new',
    ])
    expect(result.discovery).toMatchObject({
      complete: true,
      sitemap: 'read',
      urlsInNavigation: 1,
      urlsInSitemap: 2,
      outsideScope: 2,
    })
    expect(result.discovery.duplicates).toBeGreaterThan(1)
    expect(result.articles.map((a) => a.title)).toEqual(['Home', 'Extra', 'Guide'])
    expect(result.articles[0]?.links).toEqual([{ url: 'page-0.md', target: '/docs/new' }])
    expect(result.articles[2]?.links[0]?.target).toBe('/docs/')
  })
  it('blocks denied paths before any article requests and treats malformed inventories as incomplete', async () => {
    const denied = await site({
      '/robots.txt': ok('User-agent: QuackbackDocsReader\nDisallow: /docs/'),
    })
    expect(denied.calls).toEqual(['/robots.txt'])
    expect(denied.discovery.reason).toBe('robots')
    for (const malformed of ['<sitemapindex/>', '<urlset><url>', '<!DOCTYPE urlset><urlset/>']) {
      const result = await site({ '/sitemap.xml': ok(malformed) })
      expect(result.discovery).toMatchObject({ reason: 'sitemap', complete: false })
      expect(result.articles).toEqual([])
    }
    const deniedChild = await site({
      '/robots.txt': ok('User-agent: *\nDisallow: /docs/internal'),
      '/sitemap.xml': sitemap(['/docs/internal']),
      '/docs/': page('Home'),
    })
    expect(deniedChild.calls).not.toContain('/docs/internal')
    expect(deniedChild.discovery.pages.at(-1)?.status).toBe('blocked')
    expect(deniedChild.articles).toEqual([])
  })
  it('requires an explicit documentation edition and preserves the selection boundary', async () => {
    const pages = {
      '/sitemap.xml': sitemap(['/docs/v1/', '/docs/v2/']),
      '/docs/': page('Home'),
      '/docs/v1/': page('First'),
      '/docs/v2/': page('Second'),
    }
    const mixed = await site(pages)
    expect(mixed.discovery.complete).toBe(false)
    expect(mixed.discovery.pages.filter((p) => p.status === 'version_or_language')).toHaveLength(2)
    expect(mixed.calls).not.toContain('/docs/v2/')
    const chosen = await site(pages, { ...options, root: origin + '/docs/v2/' })
    expect(chosen.discovery.complete).toBe(true)
    expect(chosen.articles.map((a) => a.title)).toEqual(['Second'])
    expect(chosen.calls).not.toContain('/docs/v1/')
  })
  it('keeps external sitemap entries out even if they share the selected path', async () => {
    const result = await site({
      '/sitemap.xml': ok(
        '<urlset><url><loc>https://reference.example.org/docs/other</loc></url></urlset>'
      ),
      '/docs/': page('Home'),
    })
    expect(result.discovery.outsideScope).toBe(1)
    expect(result.discovery.complete).toBe(true)
    expect(result.calls).not.toContain('/docs/other')
  })

  it('requires a new selection for an external redirect to the same path prefix', async () => {
    const result = await site({
      '/docs/': { status: 302, location: 'https://new.example.org/docs/intro' },
      '/docs/intro': page('New location'),
    })
    expect(result.discovery.pages).toEqual([{ path: '/docs/', status: 'outside_scope' }])
    expect(result.calls).not.toContain('/docs/intro')
    expect(result.articles).toEqual([])
  })

  it('marks a sitemap with user information incomplete before requesting the article', async () => {
    const result = await site({
      '/sitemap.xml': ok(
        '<urlset><url><loc>https://name@docs.example.org/docs/hidden</loc></url></urlset>'
      ),
      '/docs/': page('Home'),
    })
    expect(result.discovery).toMatchObject({ complete: false, reason: 'invalid_url' })
    expect(result.calls).not.toContain('/docs/hidden')
    expect(result.articles).toEqual([])
  })
  it('keeps a query-specific sitemap page out of a static collection', async () => {
    const result = await site({
      '/sitemap.xml': sitemap(['/docs/guide?lang=en']),
      '/docs/': page('Start'),
    })
    expect(result.discovery.reason).toBe('invalid_url')
    expect(result.calls).not.toContain('/docs/guide')
    expect(result.articles).toEqual([])
  })

  it('requires a Docusaurus preview edition to be selected explicitly', async () => {
    const docs = {
      '/sitemap.xml': sitemap(['/docs/next/guide']),
      '/docs/': page('Now'),
      '/docs/next/': page('Preview'),
      '/docs/next/guide': page('Unreleased'),
    }
    const current = await site(docs)
    expect(current.calls).not.toContain('/docs/next/guide')
    expect(current.discovery.pages.at(-1)?.status).toBe('version_or_language')
    const preview = await site(docs, { ...options, root: origin + '/docs/next/' })
    expect(preview.articles.map((a) => a.title)).toEqual(['Preview', 'Unreleased'])
  })

  it('caps discovery and never stages a partial selection', async () => {
    const result = await site({
      '/sitemap.xml': sitemap(Array.from({ length: 48 }, (_, i) => '/docs/guide-' + i)),
    })
    expect(result.discovery).toMatchObject({ reason: 'page_limit', complete: false })
    expect(result.discovery.pages).toHaveLength(25)
    expect(result.articles).toEqual([])
    expect((await site({ '/docs/': { status: 0, blocked: 'byte_limit' } })).discovery.reason).toBe(
      'byte_limit'
    )
    expect((await site({}, { ...options, deadline: 0 })).discovery.reason).toBe('deadline')
  })
  it('catches login walls, duplicate pages, out-of-scope redirects and loops', async () => {
    for (const [value, reason] of [
      [{ status: 401 }, 'login'],
      [{ status: 403 }, 'login'],
      [{ status: 404 }, 'unreachable'],
      [page('Home'), 'duplicate'],
      [{ status: 302, location: 'https://other.example.org/' }, 'outside_scope'],
      [{ status: 302, location: '/docs-other' }, 'outside_scope'],
    ] as const) {
      const result = await site({
        '/docs/': page('Home'),
        '/sitemap.xml': sitemap(['/docs/page']),
        '/docs/page': value,
      })
      expect(result.discovery.pages.at(-1)?.status).toBe(reason)
      expect(result.discovery.complete).toBe(false)
      expect(result.articles).toHaveLength(0)
    }
    const cycle = await site({
      '/docs/': page('Home'),
      '/sitemap.xml': sitemap(['/docs/page']),
      '/docs/page': { status: 302, location: '/docs/page' },
    })
    expect(cycle.discovery.reason).toBe('unresolved_links')
  })
  it('does not treat nested image URLs in a sitemap as pages', () => {
    expect(
      sitemapLocations(
        '<urlset xmlns:image="urn:image"><url><loc>https://docs.example.org</loc><image:image><image:loc>https://images.example.org</image:loc></image:image></url></urlset>'
      )
    ).toEqual([origin])
  })
  it('keeps the text of a Mintlify heading that links to itself', () => {
    const render = (section: string, adapter: SiteOptions['adapter'] = 'mintlify') =>
      pageFromHtml('<article><h1>Setup</h1>' + section + '</article>', '/docs/', {
        ...options,
        adapter,
      })
    const heading =
      '<h2 id="start"><a data-component-item="heading-anchor" href="#start">Start <em>here</em></a></h2>'
    const page = render(heading)
    expect(page.status).toBe('draft')
    expect(page.article?.content).toBe('## Start *here*')
    expect(page.article?.links).toEqual([])
    for (const html of [
      heading.replace('#start', '#different'),
      heading.replace(' id="start"', ''),
      heading.replace('heading-anchor', 'link'),
      heading.replaceAll('h2', 'p'),
      heading.replace('href="#start"', 'href="/docs/other#start"'),
      '<p><a href="#start">In this article</a></p>',
    ])
      expect(render(html).status).toBe('invalid_link')
    expect(render(heading, 'docusaurus').status).toBe('invalid_link')
    expect(
      render(heading.replace('#start', 'https://example.org/guide')).article?.content
    ).toContain('https://example.org/guide')
  })
  it('preserves Mintlify code and prose while excluding known page and code actions', () => {
    const render = (body: string) =>
      pageFromHtml(
        '<article data-layout-item="article"><header><div data-layout-item="eyebrow">Library</div><h1>Setup</h1><div data-layout-item="page-actions" data-component-item="button-group"><button>Copy page</button></div></header>' +
          body +
          '</article>',
        '/docs/',
        { ...options, adapter: 'mintlify' }
      )
    const ok = render(
      '<p>First step</p><div data-component-item="code-block"><div data-component-item="code-block-actions"><button>Copy</button></div><pre><span><template>preview</template>one\ntwo</span></pre></div>'
    )
    expect(ok.status).toBe('draft')
    expect(ok.article!.title).toBe('Setup')
    expect(ok.article!.content).toContain('First step')
    expect(ok.article!.content).toContain('one\ntwo')
    expect(ok.article!.content).not.toMatch(/Copy|preview|Library/)
    for (const html of [
      '<button>Try it</button>',
      '<div data-component-item="code-block-tabs"><button>Example</button></div>',
      '<div data-component-item="button-group"><button>Save</button></div>',
    ]) {
      expect(render(html).status).toBe('unsupported')
    }
  })
  it('keeps Docusaurus Prism line breaks and admonition text, while blocking actual illustrations', () => {
    const render = (html: string) =>
      pageFromHtml(
        '<article class="theme-doc-markdown"><h1>Config</h1>' + html + '</article>',
        '/docs/',
        options
      )
    const first = render(
      '<div class="admonitionHeading_X"><span class="admonitionIcon_ab12"><svg><path d="M0 0"/></svg></span>Important</div><pre><code><div class="token-line">a<br></div><div class="token-line">b<br></div></code></pre>'
    )
    expect(first.status).toBe('draft')
    expect(first.article!.content).toContain('Important')
    expect(first.article!.content).toContain('a\nb\n')
    for (const html of [
      '<svg><path d="M0 0"/></svg>',
      '<span class="admonitionIcon_X"><svg><text>Chart</text></svg></span>',
    ]) {
      expect(render(html).status).toBe('asset')
    }
  })
  it('supports a single main landmark and excludes MkDocs permalink glyphs', () => {
    const html =
      '<div role="main"><h1>Intro<a class="headerlink" title="Permanent link" href="#intro">¶</a></h1><p>Body</p></div>'
    const render = (markup: string) =>
      pageFromHtml(markup, '/docs/', { ...options, adapter: 'website' })
    const ok = render(html)
    expect(ok.article).toMatchObject({ title: 'Intro', content: 'Body' })
    expect(render(html + html).status).toBe('unsupported')
  })
  it('skips fallback and hidden text when the visible content is present', () => {
    const page = pageFromHtml(
      '<article><h1>Basics</h1><p>First step</p><noscript>Enable JavaScript</noscript><p hidden>Alternative copy</p><p>Second step</p></article>',
      '/docs/',
      options
    )
    expect(page.status).toBe('draft')
    expect(page.article?.content).toContain('First step')
    expect(page.article?.content).toContain('Second step')
    expect(page.article?.content).not.toMatch(/Enable JavaScript|Alternative copy/)
  })
  it('bounds flat element counts even for a short article', () => {
    const render = (n: number) =>
      pageFromHtml(
        '<article><h1>Examples</h1>' + '<span></span>'.repeat(n) + '<p>Short</p></article>',
        '/docs/',
        options
      )
    expect(render(100).status).toBe('draft')
    expect(render(30001).status).toBe('too_large')
  })

  it('bounds markup nesting, code fences and final article length', () => {
    const render = (body: string) =>
      pageFromHtml('<article><h1>Examples</h1>' + body + '</article>', '/docs/', options)
    expect(render('<div>'.repeat(105) + 'Text' + '</div>'.repeat(105)).status).toBe('too_large')
    const tick = String.fromCharCode(96)
    expect(render('<pre>' + tick.repeat(99) + '</pre>').status).toBe('draft')
    expect(render('<pre>' + tick.repeat(100) + '</pre>').status).toBe('unsupported')
    expect(render('<p>' + 'x'.repeat(200_000) + '</p>').status).toBe('draft')
    expect(render('<p>' + 'x'.repeat(200_001) + '</p>').status).toBe('too_large')
  })

  it('avoids pages that relocate their links or refresh on load', () => {
    for (const head of ['<base href="/preview/">', '<meta http-equiv="Refresh" content="30">']) {
      const result = pageFromHtml(
        '<head>' + head + '</head><article><h1>Start</h1>Guide</article>',
        '/docs/',
        options
      )
      expect(result.status).toBe('unsupported')
    }
  })

  it('does not include hidden template text or stylesheet contents in the article', () => {
    const result = pageFromHtml(
      '<article><h1>Guide</h1><template><h1>Template heading</h1></template><style>p{color:red}</style><p>Ready</p></article>',
      '/docs/',
      options
    )
    expect(result.article?.content).toBe('Ready')
  })

  it('keeps static document structure and refuses content that cannot transfer', () => {
    const rendered = pageFromHtml(
      '<html lang="en"><nav>Do not import</nav><main><article class="theme-doc-markdown"><header><h1>Setup</h1></header><h2>What next?<a class="hash-link" href="#next">#</a></h2><p>Set <code>project</code> in <strong>Settings</strong></p><ul><li>One</li><li>Two</li></ul><pre><code>arg &lt; 2</code></pre><p><a href="https://other.example.org/help">Contact</a></p></article></main><script>neverRun()</script></html>',
      '/docs/',
      options
    )
    expect(rendered.status).toBe('draft')
    const text = rendered.article!.content
    expect(text).toContain('## What next?')
    expect(text).toContain('Set `project` in **Settings**')
    expect(text).toContain('- One\n- Two')
    expect(text).toContain('arg < 2')
    expect(text).toContain('[Contact](https://other.example.org/help)')
    expect(text).not.toMatch(/neverRun|Do not import/)
    for (const [markup, status] of [
      ['<img src="photo.png">', 'asset'],
      ['<iframe src="other"></iframe>', 'asset'],
      ['<input type="password">', 'login'],
      ['<a href="javascript:void(0)">Go</a>', 'invalid_link'],
      ['<a href="http://docs.example.org/guide">Go</a>', 'invalid_link'],
      ['<a href="https://name@docs.example.org/docs/test">Go</a>', 'invalid_link'],
      ['<a href="other#missing">Go</a>', 'invalid_link'],
      ['<table><tr><td>Cell</td></tr></table>', 'unsupported'],
    ] as const)
      expect(
        pageFromHtml('<article><h1>Docs</h1>' + markup + '</article>', '/docs/', options).status
      ).toBe(status)
    expect(
      pageFromHtml(
        '<html lang="es"><article><h1>ES</h1><p>Hola</p></article></html>',
        '/docs/',
        options
      ).status
    ).toBe('version_or_language')
  })
})
