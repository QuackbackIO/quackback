import assert from 'node:assert/strict'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { posts, guides } from './source-contracts.mjs'

export const size = 500
const feedback = Object.keys(posts)
const documents = Object.keys(guides)
export const postType = (i, mix) => (mix ? feedback[Math.floor(i / size) % feedback.length] : 'csv')
export const articleType = (i, mix) =>
  mix ? documents[Math.floor(i / size) % documents.length] : 'markdown'
export const articleBatches = (n, mix) => Math.max(Math.ceil(n / 10), mix ? documents.length : 1)
const padded = (n) => String(n).padStart(6, '0')
const fixture = (path) => readFile(new URL('./fixtures/' + path, import.meta.url), 'utf8')

export function syntheticPost(n) {
  const day = String((n % 28) + 1).padStart(2, '0')
  return {
    source_id: padded(n),
    title: 'Feature ' + padded(n) + (n % 13 ? '' : ' • 日本語 🦆'),
    content:
      'Workspace ' +
      (n % 127) +
      ', request "' +
      n +
      '"\n' +
      (n % 31 ? 'Improve filters.' : 'Ångström '.repeat(300).trim()),
    author_name: 'Customer ' + (n % 257),
    author_email: 'client' + (n % 257) + '@example.test',
    vote_count: (n * 19) % 23,
    created_at: '2024-02-' + day + 'T12:34:56.789Z',
    status: n % 5 === 0 ? 'planned' : 'open',
  }
}

// The audit models what each format can preserve, independently of the CSV
// header mapper. A requester, insight or staff member never implies a vote.
export function expectedPost(n, goal, mix) {
  const type = postType(Math.min(n, goal - 1), mix)
  const row = syntheticPost(n)
  if (['featurebase', 'productboard', 'canny-ideas'].includes(type)) row.vote_count = 0
  if (type === 'productboard') row.status = 'open'
  return row
}

export function mappedPost(type, template, boardId) {
  const cols = type === 'canny-ideas' ? posts[type].columns : {}
  return {
    targetBoardId: boardId,
    visibility: 'private',
    votes: ['featurebase', 'canny-ideas', 'productboard'].includes(type) ? 'none' : 'counts_only',
    columns: { ...template.columns, ...cols },
    statuses: posts[type].statuses ?? {},
  }
}
const samples = {
  intermediate: 'posts',
  canny: 'feedback',
  'canny-ideas': 'ideas',
  featurebase: 'posts',
  uservoice: 'ideas-voters',
  productboard: 'notes',
}
function columns(type, n, account = 1) {
  const {
    source_id: id,
    title,
    content,
    author_name: name,
    author_email: email,
    vote_count: votes,
    created_at: date,
    status,
  } = syntheticPost(n)
  const label = status === 'planned' ? 'Planned' : 'Open'
  const user = (n % 257) + 1
  const url = 'https://ideas.example.org/p/' + id
  switch (type) {
    case 'intermediate':
      return [id, title, content, email, name, 'team', status, 'published', '', votes, date]
    case 'canny':
      return [title, content, votes, 0, date, '', label, url, '', name, 'Admin', 'Owner', 0]
    case 'canny-ideas':
      return [title, content, label, 'Portal', 'Admin', votes + 2, 2, 1, 'Owner', date, id, name]
    case 'featurebase':
      return [
        title,
        content,
        votes + 1,
        date,
        name,
        '',
        url,
        user.toString(16).padStart(24, '0'),
        '',
        email,
        'Feedback',
        label,
        '',
        0,
        'Web',
      ]
    case 'uservoice':
      return [
        n + 1,
        title,
        content,
        url,
        date,
        n % 2 ? 'Published' : 'Approved',
        user,
        name,
        email,
        votes,
        1,
        user,
        'Member ' + user,
        'member' + user + '@example.test',
        account,
        label,
        'Web',
        '',
      ]
    case 'productboard':
      return [
        n + 1,
        date,
        title,
        content,
        'processed',
        'Editor',
        'editor@example.test',
        '',
        '',
        name,
        email,
        'Example',
        'example.test',
        n % 31,
        'https://example.org/ref/' + (n % 31),
        '',
        '2d449cba-dbe5-46f2-a6a4-' + String(n).padStart(12, '0'),
        date,
        '32bc09dc-a354-4a18-b697-c09f2454c52c',
      ]
    case 'csv':
      return Object.values(syntheticPost(n))
    default:
      throw Error('Unsupported synthetic format')
  }
}
export async function postBatch(dir, type, start) {
  await mkdir(dir, { recursive: true })
  if (type === 'json') {
    const records = Array.from({ length: size }, (_, i) => syntheticPost(i + start))
    const lines = Math.floor(start / (feedback.length * size)) % 2 === 0
    await writeFile(
      join(dir, lines ? 'posts.jsonl' : 'posts.json'),
      lines ? records.map((r) => JSON.stringify(r)).join('\n') + '\n' : JSON.stringify(records)
    )
    return size
  }
  const header =
    type === 'csv'
      ? Object.keys(syntheticPost(0)).join(',')
      : (await fixture(type + '/' + samples[type] + '.csv')).split(/\r?\n/)[0]
  const rows = [header]
  const ncols = header.split(',').length
  const add = (values) => {
    assert.equal(values.length, ncols, type)
    rows.push(values.map((v) => '"' + String(v).replaceAll('"', '""') + '"').join(','))
  }
  for (let i = start; i < start + size; i++) {
    add(columns(type, i))
    if (type === 'uservoice' && i % 4 === 0) add(columns(type, i, 2))
  }
  await writeFile(join(dir, 'posts.csv'), '\ufeff' + rows.join('\r\n') + '\r\n')
  return rows.length - 1
}

// Each 500-page selection is a closed ring, with both forward and backward
// links. Confluence inputs here are post-conversion Markdown. The small
// native HTML export is exercised independently in the platform suite.
export async function articleBatch(dir, type, start) {
  const ext = ['mintlify', 'fern'].includes(type) ? '.mdx' : '.md'
  const sub =
    type === 'fern'
      ? 'pages'
      : type === 'readme'
        ? 'Synthetic'
        : ['docusaurus', 'mkdocs'].includes(type)
          ? 'docs'
          : ''
  const stems = Array.from({ length: size }, (_, i) => {
    const id = padded(start + i)
    if (type === 'notion') return 'Topic ' + id + ' 9313244a1e2c4990b9e15b47af' + id
    if (type === 'confluence') return 'Topic_' + id
    // A namespace can only have one page at README.md. Later selections
    // point their landing page at a distinct source path.
    if (type === 'gitbook' && start < documents.length * size && i === 0) return 'README'
    return 'topic-' + id
  })
  const name = (i) => stems[i] + ext
  const href = (i) => (type === 'mintlify' ? '/' + stems[i] : encodeURIComponent(name(i)))
  const output = join(dir, sub)
  await mkdir(output, { recursive: true })
  for (let i = 0; i < size; i += 25) {
    await Promise.all(
      Array.from({ length: 25 }, (_, j) => {
        const index = i + j,
          n = start + index
        const next = href((index + 1) % size)
        const prev = href((index + size - 1) % size)
        const title = 'Handbook ' + padded(n)
        const frontmatter = type === 'readme' ? `---\ntitle: ${title}\nhidden: false\n---\n` : ''
        return writeFile(
          join(output, name(index)),
          `${frontmatter}# ${title}\n\nLook up **topic ${n}** – café.\n\n[Next](${next}) and [Previous](${prev}).\n`
        )
      })
    )
  }
  const metadata = (file, data) =>
    writeFile(join(dir, file), typeof data === 'string' ? data : JSON.stringify(data))
  switch (type) {
    case 'mintlify': {
      const config = JSON.parse(await fixture('mintlify/docs.json'))
      config.navigation.pages[0].pages = stems
      return metadata('docs.json', config)
    }
    case 'docusaurus':
      await mkdir(join(dir, 'src', 'pages'), { recursive: true })
      await metadata(
        'src/pages/index.js',
        (await fixture('docusaurus/src/pages/index.js')).replace('/docs/start', '/docs/' + stems[0])
      )
      await metadata('docusaurus.config.js', await fixture('docusaurus/docusaurus.config.js'))
      return metadata('sidebars.js', 'export default ' + JSON.stringify({ guide: stems }) + '\n')
    case 'gitbook':
      if (name(0) !== 'README.md')
        await metadata('.gitbook.yaml', 'structure:\n  readme: ' + name(0) + '\n')
      return metadata(
        'SUMMARY.md',
        '# Contents\n\n' + stems.map((x, i) => '* [' + x + '](' + name(i) + ')').join('\n') + '\n'
      )
    case 'readme':
      await metadata('_order.yaml', '- Synthetic\n')
      return metadata('Synthetic/_order.yaml', stems.map((x) => '- ' + x).join('\n') + '\n')
    case 'mkdocs':
      return metadata(
        'mkdocs.yml',
        'site_name: Handbook\nnav:\n' +
          stems.map((x, i) => '  - ' + x + ': ' + name(i)).join('\n') +
          '\n'
      )
    case 'fern':
      return metadata(
        'docs.yml',
        'instances: []\ntitle: Workspace\nnavigation:\n  - section: Get started\n    contents:\n' +
          stems
            .map((x, i) => '      - page: ' + x + '\n        path: pages/' + name(i))
            .join('\n') +
          '\n'
      )
  }
}
