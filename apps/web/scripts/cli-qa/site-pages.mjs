// Test process preload only. Supply saved HTTP responses at the outbound
// transport boundary. No real site, network connection or credential needed.
import { mock } from 'bun:test'
import { appendFileSync, readdirSync, readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'

const name = process.env.QB_CLI_SITE_FIXTURE
const dir = join(process.cwd(), '_ssr')
const chunks = readdirSync(dir).filter((file) => /^ssrf-guard-[\w-]+\.mjs$/.test(file))
if (
  !/^site[a-z]+$/.test(name) ||
  chunks.length !== 1 ||
  !new RegExp('^/qb_cli_test_[a-f0-9]{12}_' + name + '$').test(
    new URL(process.env.DATABASE_URL).pathname
  )
)
  throw Error('Expected an isolated CLI site fixture and one transport module')
const modulePath = join(dir, chunks[0])
const network = { ...(await import(modulePath)) }
if (typeof network.safeFetch !== 'function') throw Error('Missing site transport')
const root = 'https://docs.example.org'
const xml = (paths) =>
  '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' +
  paths.map((path) => '<url><loc>' + root + path + '</loc></url>').join('') +
  '</urlset>'
const article = (title, body) => {
  const css =
    name === 'sitemintlify' ? 'mdx-content' : name === 'sitedocusaurus' ? 'theme-doc-markdown' : ''
  const payload = '<p>' + body + '</p>'
  const heading = '<h1>' + title + '</h1>'
  // Require the branded selector to avoid ambiguous <main> elements.
  return (
    '<html lang="en"><body><nav><a href="./extra">More</a></nav>' +
    (css
      ? '<main>Menu</main><main>' +
        heading +
        '<div class="' +
        css +
        '">' +
        payload +
        '</div></main>'
      : '<article>' + heading + payload + '</article>') +
    '</body></html>'
  )
}
const html = (body, mime = 'text/html') => new Response(body, { headers: { 'content-type': mime } })
async function saved(url, options) {
  const { origin, pathname: path } = new URL(url)
  const headers = new Headers(options.headers)
  if (
    origin !== root ||
    options.method !== 'GET' ||
    headers.has('cookie') ||
    headers.has('authorization')
  )
    throw Error('Unexpected site request')
  appendFileSync(process.env.QB_CLI_SITE_LOG, path + '\n')
  if (path === '/robots.txt')
    return html(
      'User-agent: *\nDisallow: ' + (name === 'siterobots' ? '/docs/' : '/internal/'),
      'text/plain'
    )
  if (name.startsWith('siteexample')) {
    const directory = dirname(process.env.QB_CLI_SITE_LOG)
    const target = readFileSync(join(directory, 'saved-path.txt'), 'utf8')
    if (path === '/sitemap.xml') return html(xml([target]), 'application/xml')
    if (path === target) return html(readFileSync(join(directory, 'saved-page.html')))
    return new Response(null, { status: 404 })
  }
  if (path === '/sitemap.xml') {
    if (name === 'sitelimit')
      return html(xml(Array.from({ length: 32 }, (_, i) => '/docs/guide-' + i)), 'application/xml')
    if (name === 'sitemissing') return new Response(null, { status: 404 })
    return html(xml(['/docs/', '/docs/old', '/docs/old', '/other/']), 'application/xml')
  }
  if (path === '/docs/old') return new Response(null, { status: 301, headers: { location: 'new' } })
  if (path === '/docs/') return html(article('Start', 'Follow the <a href="./old">guide</a>.'))
  if (path === '/docs/new') return html(article('Guide', 'Back to the <a href="./">start</a>.'))
  if (path === '/docs/extra')
    return html(
      article('Extra', name === 'siteasset' ? '<img src="missing.png">' : 'More information.')
    )
  return new Response(null, { status: 404 })
}
mock.module(modulePath, () => ({ ...network, safeFetch: saved }))
