import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const records = (n, f) => Array.from({ length: n }, (_, i) => f(i))
const fixture = async (path) =>
  JSON.parse(await readFile(new URL('./fixtures/' + path + '.json', import.meta.url), 'utf8'))
const lines = (rows) => rows.map((r) => JSON.stringify(r)).join('\n') + '\n'
const output = (root, name, body) =>
  writeFile(join(root, name), typeof body === 'string' ? body : JSON.stringify(body))
const pages = 25,
  perPage = 100,
  articles = pages * perPage

async function intercom(root) {
  const first = await fixture('intercom/page-1'),
    second = await fixture('intercom/page-2')
  for (let i = 0; i < pages; i++) {
    const data = records(perPage, (j) => {
      const n = i * perPage + j + 1
      const item = structuredClone((n % 2 === 0 ? first : second).data[0])
      item.id = String(n)
      item.url = 'https://help.example.org/en/articles/' + n
      if (item.translated_content) item.translated_content.en.url = item.url
      return item
    })
    await output(root, 'list-' + i + '.json', {
      ...first,
      total_count: articles,
      pages: { ...first.pages, page: i + 1, per_page: perPage, total_pages: pages },
      data,
    })
  }
}
async function zendesk(root) {
  // Consolidated lists, with a source-locale translation for each parent.
  const [parent] = (await fixture('zendesk/articles')).articles
  const translations = (await fixture('zendesk/translations')).translations
  const url = (locale, id) => 'https://docs.example.org/hc/' + locale + '/articles/' + id
  await output(
    root,
    'articles.json',
    records(articles, (i) => ({ ...parent, id: i + 1, html_url: url(parent.locale, i + 1) }))
  )
  await output(
    root,
    'translations.jsonl',
    lines(
      records(articles * 2, (i) => {
        const t = translations[i % 2],
          id = 1 + Math.floor(i / 2)
        return { ...t, source_id: id, id: i + 1, html_url: url(t.locale, id) }
      })
    )
  )
}
async function helpscout(root) {
  const parent = (await fixture('helpscout/01-list')).articles
  const { article } = await fixture('helpscout/02-detail')
  const fields = (n) => ({
    id: n.toString(16).padStart(24, '0'),
    number: n,
    publicUrl: 'https://help.example.org/article/' + n + '-filters',
  })
  for (let i = 0; i < pages; i++) {
    const items = records(perPage, (j) => ({ ...parent.items[0], ...fields(i * perPage + j + 1) }))
    await output(root, 'list-' + i + '.json', {
      articles: { page: i + 1, pages, count: articles, items },
    })
  }
  await output(
    root,
    'z-details.jsonl',
    lines(records(articles, (i) => ({ article: { ...article, ...fields(i + 1) } })))
  )
}
async function crisp(root) {
  const samples = (
    await readFile(new URL('./fixtures/crisp/joined.jsonl', import.meta.url), 'utf8')
  )
    .trim()
    .split('\n')
    .map((s) => JSON.parse(s))
  await output(
    root,
    'joined.jsonl',
    lines(
      records(articles * 2, (i) => {
        const n = 1 + Math.floor(i / 2)
        const record = { ...samples[i % 2], tree_path: 'orders/shipping-' + n + '.md' }
        if (record.url) {
          record.url = 'https://docs.example.org/en/article/shipping-' + n + '/'
          record.entity_id = '1a92e42d-e762-428f-b6c4-' + String(n).padStart(12, '0')
        }
        return record
      })
    )
  )
}
async function people(root) {
  await output(
    root,
    'people.csv',
    'id,name,email,role,email_verified\n' +
      records(
        40000,
        (i) => 'P' + i + ',Member ' + i + ',member' + i + '@example.test,member,false'
      ).join('\n')
  )
  await output(
    root,
    'companies.csv',
    'id,name,domain\n' +
      records(10000, (i) => 'C' + i + ',Team ' + i + ',team' + i + '.example.test').join('\n')
  )
  await output(
    root,
    'memberships.csv',
    'company_id,person_id\n' +
      records(50000, (i) => 'C' + ((i + (i >= 40000 ? 1 : 0)) % 10000) + ',P' + (i % 40000)).join(
        '\n'
      )
  )
}
async function html(root) {
  for (let i = 0; i < 5000; i += 25) {
    await Promise.all(
      records(25, (j) => {
        const n = i + j
        return output(
          root,
          n + '.html',
          `<!doctype html><html lang="en"><head><title>Help ${n}</title></head><body><article><h1>Topic ${n}</h1><p>Café &amp; tea.</p><a href="${(n + 1) % 5000}.html">Next</a></article></body></html>`
        )
      })
    )
  }
}
const generate = { intercom, zendesk, helpscout, crisp, people, html }
export async function bulkInput(type, path) {
  await mkdir(path)
  await generate[type](path)
}
