// Cross-check saved reports against the tarball, pinned upstream projects and
// independently parsed input files. This reads reports without a running API.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile, readdir } from 'node:fs/promises'
import { relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { scenarios } from './scenarios.mjs'
import { platforms, spreadsheets } from './platforms.mjs'
import { fixtures as publicFixtures, published } from './published.mjs'
import { livePublic } from './rendered.mjs'
import { compiled } from './compiled.mjs'
import { recipes } from './recipes.mjs'
import { rollback } from './rollback.mjs'
import { posts, guides, inventories } from './source-contracts.mjs'
import { articleType, postType, size } from './scale-inputs.mjs'
import { readmeTreeDigest } from './readme-sample.mjs'

const {
  values,
  positionals: [manifest, artifact, ...files],
} = parseArgs({
  allowPositionals: true,
  options: {
    bundle: { type: 'boolean' },
    complete: { type: 'boolean' },
    help: { type: 'boolean', short: 'h' },
  },
})
if (values.help || !manifest || !artifact || (values.bundle ? files.length > 0 : !files.length)) {
  console.log(
    'Usage: node verify-reports.mjs [--complete] <provenance.json> <cli.tgz> <report.json> [...]\n       node verify-reports.mjs [--complete] --bundle <evidence.json> <cli.tgz>'
  )
  process.exit(values.help ? 0 : 2)
}

const json = async (path) => JSON.parse(await readFile(path, 'utf8'))
const hash = (raw) => createHash('sha256').update(raw).digest('hex')
const input = await json(manifest)
const proof = values.bundle ? input.proof : input
const runs = values.bundle ? input.runs : await Promise.all(files.map(json))
assert.ok(Array.isArray(runs) && runs.length, 'Expected at least one saved run')
const packed = hash(await readFile(artifact))
const expected = await json(new URL('./upstream-lock.json', import.meta.url))
const pages = await json(new URL('./public-pages.json', import.meta.url))
const catalog = await json(
  new URL('../../../../packages/cli/src/import/catalog.json', import.meta.url)
)
const sourceKinds = new Map(
  [
    [posts, 'posts'],
    [guides, 'drafts'],
    [inventories, 'inventory'],
  ].flatMap(([specs, kind]) => Object.keys(specs).map((id) => [id, kind]))
)
const guideIds = catalog
  .map(({ id }) => id)
  .filter((id) => !sourceKinds.has(id) && !['quackback', 'website', 'zip'].includes(id))
  .sort()
const fixtures = new URL('./fixtures/', import.meta.url)
const actualFiles = (await readdir(fixtures, { recursive: true, withFileTypes: true }))
  .filter((e) => e.isFile())
  .map((e) =>
    [relative(fileURLToPath(fixtures), e.parentPath), e.name]
      .filter(Boolean)
      .join(sep)
      .split(sep)
      .join('/')
  )
assert.deepEqual(
  actualFiles.sort(),
  Object.keys(proof.fixtures).sort(),
  'Recreate the proof after changing the fixture set'
)
const fixtureTrees = new Map()
for (const name of actualFiles.sort()) {
  const [type, ...parts] = name.split('/')
  const raw = await readFile(new URL(name.split('/').map(encodeURIComponent).join('/'), fixtures))
  const tree = fixtureTrees.get(type) ?? createHash('sha256')
  tree.update(JSON.stringify([parts.join('/'), raw.length])).update(raw)
  fixtureTrees.set(type, tree)
  assert.ok(
    name
      .split('/')
      .every(
        (part) =>
          part && part !== '.' && part !== '..' && !part.includes('\\') && !part.includes(':')
      )
  )
  assert.equal(hash(raw), proof.fixtures[name], 'Fixture changed: ' + name)
}
assert.deepEqual(
  Object.fromEntries(Array.from(fixtureTrees, ([type, tree]) => [type, tree.digest('hex')])),
  proof.fixtureDigests,
  'Fixture folders differ'
)
assert.deepEqual(
  [...new Set(Object.keys(proof.samples).map((name) => name.split('/')[0]))].sort(),
  Object.keys(expected).sort(),
  'Unexpected public project list'
)
for (const [name, lock] of Object.entries(expected)) {
  const root = name + '/'
  const entries = Object.keys(proof.samples)
    .filter((path) => path.startsWith(root))
    .sort()
  const signature = entries
    .map((key) => proof.samples[key] + '  ' + key.slice(root.length) + '\n')
    .join('')
  assert.equal(hash(signature), lock, 'Unexpected public project ' + name)
}

const recipeFiles = {}
for (const name of [
  'github.jq',
  'github.json',
  'github.map.json',
  'github.raw.json',
  'linear.csv',
  'linear.map.json',
]) {
  recipeFiles[name] = hash(await readFile(new URL('./recipes/' + name, import.meta.url)))
}

const names = {
  standard: Object.keys(scenarios),
  platforms: Object.keys(platforms),
  sheets: Object.keys(spreadsheets('.')),
  rollback: Object.keys(rollback),
  recipes: Object.keys(recipes),
  published: Object.keys(published('.')),
  live: Object.keys(livePublic('.')),
  compiled: Object.keys(compiled('.')),
  scale: ['scale'],
}
let scaleProfile
let sheetProfile
function confirmInputs(suite, rows) {
  const source = (name) => rows.get(name).source
  if (suite === 'standard') assert.ok(rows.get('integration').httpTests > 0, 'Missing HTTP tests')
  if (suite === 'platforms') {
    assert.deepEqual(
      source('archives'),
      { type: 'quackback', entities: 12, users: 7, leads: 5003, posts: 5013, refused: true },
      'Incomplete native archive check'
    )
    assert.deepEqual(
      source('limits'),
      { inspected: 100000, overLimit: 100001, restricted: 5, ambiguous: 2 },
      'Missing row limit, visibility or ambiguous JSON check'
    )
    assert.deepEqual(
      source('readmetree'),
      {
        type: 'readme',
        sha256: readmeTreeDigest(),
        verified: 6,
        links: 4,
        unchanged: 6,
        refused: true,
      },
      'Missing ReadMe category or index checks'
    )
    for (const type of ['docusaurus', 'gitbook', 'mintlify', 'mkdocs', 'readme', 'fern']) {
      assert.deepEqual(
        source('source' + type).nested,
        { excluded: 1, unchanged: 2 },
        'Nested project replay differs for ' + type
      )
    }
    for (const type of ['gitbook', 'mkdocs']) {
      const checked = proof.expanded.projects[type]
      assert.match(checked.sha256, /^[a-f0-9]{64}$/)
      assert.equal(checked.pages, 2)
      assert.equal(
        type === 'gitbook' ? checked.invalidDirectoryRejected : checked.strictBuild,
        true,
        'Missing project validation'
      )
      assert.deepEqual(
        source(type + 'project'),
        {
          type,
          sha256: checked.sha256,
          excluded: type === 'gitbook' ? 2 : 5,
          verified: 2,
          links: 2,
          unchanged: 2,
          changedPathRefused: true,
          refused: true,
        },
        'Incorrect project scope or path conflict for ' + type
      )
    }
    const throttle = source('throttle')
    assert.ok(throttle.retryAfterSeconds > 0 && throttle.readBefore429 > 0 && throttle.resumed > 0)
    assert.equal(throttle.readBefore429 + throttle.resumed, 213, 'Incomplete pagination recovery')
    for (const name of ['sitewebsite', 'sitedocusaurus', 'sitemintlify', 'sitemissing']) {
      const website = source(name)
      assert.equal(website.verified, 3, 'Missing website drafts')
      assert.equal(website.paths, 4)
      assert.equal(website.requests, 6)
      assert.equal(website.sitemap, name === 'sitemissing' ? 'missing' : 'read')
    }
    assert.equal(source('siterobots').stopped, 'robots')
    assert.equal(source('sitelimit').stopped, 'page_limit')
    assert.equal(source('siteasset').stopped, 'incomplete_pages')
    assert.equal(
      Object.keys(proof.fixtureDigests).length,
      names.platforms.filter((n) => n.startsWith('source')).length
    )
    for (const [name, digest] of Object.entries(proof.fixtureDigests)) {
      const item = source('source' + name.replaceAll('-', ''))
      assert.equal(item.type, name)
      assert.equal(item.kind, sourceKinds.get(name), 'Wrong reader kind for ' + name)
      if (item.kind === 'inventory')
        assert.equal(item.refused, true, name + ' unexpectedly allows transfers')
      else {
        assert.ok(item.kind === 'drafts' || item.kind === 'posts')
        assert.deepEqual(
          [item.verified, item.unchanged, item.reconciled],
          [2, 2, 2],
          name + ' transfer or replay incomplete'
        )
      }
      assert.equal(item.sourceSha256, digest, 'CLI source differs from checked fixture ' + name)
    }
    assert.equal(source('sourceconfluence').refused, true, 'Unconverted HTML should be blocked')
    assert.equal(guideIds.length, 63)
    assert.deepEqual(source('catalog').guides, guideIds, 'Guide list differs from the catalog')
    const bulk = proof.expanded.bulk
    assert.equal(
      Object.keys(bulk).length,
      names.platforms.filter((n) => n.startsWith('bulk')).length
    )
    for (const [name, digest] of Object.entries(bulk)) {
      assert.equal(source('bulk' + name).sha256, digest, 'Wrong bulk selection ' + name)
    }
  }
  if (suite === 'recipes') {
    for (const [name, provider, type, stopped] of [
      ['linear', 'linear', 'csv', 'unsupported_selection'],
      ['github', 'github-issues', 'json', 'validation_failed'],
    ]) {
      assert.deepEqual(
        source('source' + name),
        {
          provider,
          type,
          inputSha256: recipeFiles[name + '.' + type],
          templateSha256: recipeFiles[name + '.map.json'],
          missingAuthor: 2,
          stopped,
          verified: 2,
          unchanged: 2,
          reconciled: 2,
        },
        'Incomplete issue transfer for ' + name
      )
    }
  }
  if (suite === 'rollback') {
    for (const [name, type, index, stored] of [
      ['rollbackposts', 'csv', 0, { rows: 500, votes: 5505, historicalProfiles: 257 }],
      ['rollbackdrafts', 'markdown', 200, { drafts: 500, links: 1000 }],
    ]) {
      assert.deepEqual(
        source(name),
        {
          type,
          sha256: proof.expanded.digests[index],
          staged: 500,
          attempts: 1,
          exit: 12,
          rolledBack: 500,
          retries: 3,
          runs: 1,
          verified: 500,
          stored,
        },
        'Incomplete final receipt recovery for ' + name
      )
    }
  }
  if (suite === 'sheets') {
    const cells = {
      csv: 18,
      intermediate: 61,
      canny: 39,
      'canny-ideas': 36,
      featurebase: 45,
      uservoice: 90,
      productboard: 57,
    }
    const profile = {}
    for (const [type, n] of Object.entries(cells)) {
      const s = source('sourcesheet' + type.replaceAll('-', ''))
      assert.equal(s.type, type)
      assert.match(s.libreOffice, /^\d+(?:\.\d+)+$/)
      assert.equal(s.cells, n, 'Missing spreadsheet cells')
      assert.equal(s.sourceSha256, proof.fixtureDigests[type], 'Wrong spreadsheet source')
      assert.deepEqual(
        [s.verified, s.unchanged, s.reconciled, s.checkedAfter],
        [2, 2, 2, 2],
        'Incomplete spreadsheet verification'
      )
      assert.deepEqual(Object.keys(s.exports).sort(), ['ods', 'xlsx'])
      const hashes = new Set([s.sourceSha256])
      for (const variant of Object.values(s.exports)) {
        assert.equal(variant.unchanged, 2, 'Spreadsheet replay changed IDs')
        assert.match(variant.sha256, /^[a-f0-9]{64}$/)
        hashes.add(variant.sha256)
      }
      assert.equal(hashes.size, 3, 'Expected a distinct spreadsheet export')
      profile[type] = s
    }
    sheetProfile ??= profile
    assert.deepEqual(profile, sheetProfile, 'Spreadsheet results differ across clients')
  }
  if (suite === 'published') {
    for (const [name, digest] of Object.entries(expected)) {
      const item = source('public' + name)
      const spec = publicFixtures[name]
      assert.equal(item.sha256, digest, 'Wrong project ' + name)
      assert.equal(item.sample, name)
      assert.equal(item.type, spec.from ?? name)
      assert.equal(item.inventory.articles, spec.n)
      assert.equal(item.code, spec.code ?? 0)
      if (spec.issue) assert.ok(item.issues[spec.issue] > 0, 'Missing issue for ' + name)
      if (!spec.whole) assert.equal(item.refused, true, 'Unreviewed selection accepted for ' + name)
      const count = spec.pages?.length ?? 0
      assert.equal(item.verified ?? 0, count, 'Public selection verification differs for ' + name)
      if (name === 'notionmarkdown') assert.equal(item.moved, count)
      assert.deepEqual(item.selection ?? [], spec.pages?.map(([path]) => path) ?? [])
    }
  }
  if (suite === 'published' || suite === 'live') {
    const live = suite === 'live'
    for (const name of Object.keys(pages)) {
      const { sha256, url, code } = proof.rendered[name]
      const item = source((live ? 'live' : 'siteexample') + name)
      assert.equal(
        live ? item.referenceSha256 : item.sha256,
        sha256,
        'Wrong rendered sample ' + name
      )
      if (live) {
        assert.equal(item.transport, 'live HTTPS')
        assert.equal(item.sitemap, 'read')
      }
      assert.equal(item.url, url)
      assert.equal(url, pages[name].url)
      assert.equal(item.adapter, pages[name].adapter)
      assert.equal(item.status, pages[name].status, 'Wrong website outcome for ' + name)
      if (item.status === 'draft') {
        assert.equal(item.verified, 1)
        assert.equal(item.codeBlocks, code.length)
        if (live) assert.equal(item.replayed, true, 'Missing live site replay')
      } else assert.equal(item.refused, true)
    }
  }
  if (suite === 'compiled') {
    assert.deepEqual(
      names.compiled.map((name) => source(name).previewExit),
      [0, 11, 0, 0, 0],
      'Wrong preview review status'
    )
    for (const name of names.compiled)
      assert.deepEqual(
        source(name).readers,
        ['markdown', 'docusaurus'],
        'Different conversion readers'
      )
    const stats = names.compiled.map((name) => source(name).stats)
    assert.deepEqual(
      stats.map((s) => [s.articles, s.links]),
      [
        [2, 2],
        [32, 32],
        [500, 1000],
        [500, 1000],
        [500, 1000],
      ],
      'Compiled page or link count differs'
    )
    assert.ok(stats.every((s) => s.skipped === 0 && s.retained === 0))
    assert.deepEqual([stats[1].code, stats[1].media, stats[1].tableCells], [32, 32, 192])
  }
  if (suite === 'scale') {
    const metrics = rows.get('scale').measurements
    assert.equal(metrics.mix, true)
    assert.equal(metrics.batches.length, 223, 'Supply a complete --scale 200 --mix report')
    assert.deepEqual(
      metrics.batches.map((b) => b.sha256),
      proof.expanded.digests,
      'CLI batches differ from independently parsed inputs'
    )
    for (const [index, b] of metrics.batches.entries()) {
      const beforeReplay = index < 220
      assert.equal(b.zip, !beforeReplay || (index + 1) % 3 === 0, 'Wrong folder or ZIP')
      assert.equal(b.kind, index < 200 || [220, 221].includes(index) ? 'post' : 'article')
      const expectedStart = beforeReplay
        ? (index < 200 ? index : index - 200) * size
        : index === 221
          ? 99501
          : 0
      assert.equal(b.offset, expectedStart, 'Wrong batch offset')
      assert.equal(b.create, beforeReplay ? size : Number(index === 221), 'Wrong number created')
      const reader = b.kind === 'post' ? postType : articleType
      assert.equal(b.type, reader(b.offset, true), 'Mismatched batch reader')
      assert.equal(b.create + b.unchanged, size)
    }
    const sum = (items, field) => items.reduce((n, item) => n + item[field], 0)
    for (const [kind, total, inputRows, sources] of [
      ['post', metrics.posts, proof.expanded.postRows, posts],
      ['article', metrics.drafts, proof.expanded.articles, guides],
    ]) {
      const batches = metrics.batches.filter((b) => b.kind === kind)
      assert.deepEqual(new Set(batches.map((b) => b.type)), new Set(Object.keys(sources)))
      assert.equal(sum(batches, 'create'), total)
      assert.equal(sum(batches, 'inputRows'), inputRows)
    }
    assert.equal(sum(metrics.batches, 'unchanged'), metrics.replayed)
    assert.equal(metrics.posts, proof.expanded.postIds)
    assert.equal(metrics.feedback.rows, metrics.posts, 'Incomplete stored post audit')
    assert.equal(
      metrics.feedback.votes,
      proof.expanded.historicalVotes,
      'Wrong historical vote total'
    )
    assert.equal(
      metrics.feedback.historicalProfiles,
      proof.expanded.historicalProfiles,
      'Wrong number of historical profiles'
    )
    assert.deepEqual(
      metrics.receiptTargets,
      [
        ...Object.keys(posts).map((type) => ({ kind: 'post', type, checked: 2 })),
        ...Object.keys(guides).map((type) => ({ kind: 'article', type, checked: 2 })),
      ],
      'Missing receipt target checks'
    )
    assert.deepEqual(metrics.documents, { drafts: metrics.drafts, links: 2 * metrics.drafts })
    assert.equal(metrics.verified, metrics.posts + metrics.drafts + metrics.replayed)
    assert.equal(metrics.planned, metrics.verified)
    assert.equal(metrics.drafts, 10000)
    assert.equal(metrics.drafts, proof.expanded.articleIds, 'Wrong article identity count')
    assert.deepEqual(
      metrics.sweeps.map((s) => s.rows),
      [metrics.posts, metrics.posts, metrics.posts, proof.expanded.plannedInWeekOne, metrics.drafts]
    )
    assert.deepEqual(
      metrics.sweeps.map((s) => s.label),
      ['votes', 'newest', 'oldest', 'planned in week one', 'drafts'],
      'Incomplete sort or filter coverage'
    )
    for (const sweep of metrics.sweeps) {
      assert.equal(sweep.pages, Math.ceil(sweep.rows / 100))
      assert.equal(sweep.segments, Math.ceil(sweep.pages / 90))
      assert.match(sweep.titleOrderSha256, /^[0-9a-f]{64}$/)
    }
    // Each database generates its own tie-breaking IDs, so each sweep compares
    // its exact order with its own database. Timings also differ by client.
    const { pacingMs, batches, sweeps, ...rest } = metrics
    assert.ok(Number.isFinite(pacingMs) && pacingMs >= 0)
    const profile = {
      ...rest,
      batches: batches.map(({ ms: _ms, ...batch }) => batch),
      sweeps: sweeps.map(({ ms: _ms, titleOrderSha256: _order, ...sweep }) => sweep),
    }
    scaleProfile ??= profile
    assert.deepEqual(profile, scaleProfile, 'Different scale results across clients')
  }
}
function confirmUpgrades(r) {
  const workspaces = new Map(r.upgrades.map((u) => [u.name, u]))
  assert.equal(workspaces.size, r.workspaces, 'Missing workspace upgrade')
  assert.equal(workspaces.size, r.upgrades.length, 'Duplicate upgrade')
  assert.deepEqual([...workspaces.keys()].sort(), [...names.standard, 'second'].sort())
  // The archived preview.8 run predates the changelog delivery column.
  // Its original six-table snapshot remains verifiable with its own tarball.
  const legacy = r.version === '0.1.0-preview.8'
  for (const u of workspaces.values()) {
    assert.equal(u.from, '0366_status_legacy_manual_writes')
    assert.match(u.to, /^\d{4}_/)
    if (legacy) {
      assert.equal(u.to, '0368_changelog_releases')
    } else {
      assert.ok(u.to >= '0373_', 'Missing preview migrations')
      assert.ok(
        Number.isSafeInteger(u.preserved.changelog_entries) && u.preserved.changelog_entries >= 0,
        'Missing changelog preservation count'
      )
    }
    assert.equal(u.starts, 2, 'Missing second migration run')
    assert.ok(u.preserved.settings === 1 && u.preserved.principal > 0)
  }
  assert.equal(workspaces.get('docs').preserved.import_runs, 1)
  assert.equal(workspaces.get('archives').preserved.posts, 5013)
  if (!legacy) assert.equal(workspaces.get('library').preserved.changelog_entries, 127)
}

const clients = ['linux-x64', 'linux-arm64', 'win32-x64']

// Derive the published support labels from the independent test contracts.
// A guide appearing in the catalog is insufficient evidence of an importer.
function confirmCatalog(input) {
  assert.equal(input.catalog.length, catalog.length, 'Source count differs')
  const modes = { posts: 'posts', drafts: 'draft_articles', inventory: 'inventory_only' }
  for (const [i, entry] of catalog.entries()) {
    const { id } = entry
    const { support, transfer, website, ...labels } = input.catalog[i]
    assert.deepEqual(labels, entry, 'Source description differs for ' + id)
    const kind = sourceKinds.get(id)
    let expected = ['guide', null]
    if (kind) expected = ['inspect', modes[kind]]
    if (id === 'quackback') expected = ['inspect', 'inventory_only']
    if (id === 'zip') expected = ['container', null]
    if (id === 'website') expected = ['plan', 'draft_articles']
    assert.deepEqual([support, transfer], expected, 'Source support differs for ' + id)
    assert.equal(
      website,
      ['website', 'docusaurus', 'mintlify'].includes(id),
      'Wrong site adapter for ' + id
    )
  }
  for (const [key, status, field, count] of [
    ['mintlify', 'needs_mapping', 'internalLinks', 2],
    ['csv', 'needs_mapping', 'historicalVotes', 34],
    ['featurebase', 'needs_mapping', 'requesters', 31],
    ['canny-ideas', 'blocked', 'insights', 88],
    ['canny-mapped', 'needs_review', 'insights', 88],
  ]) {
    const sample = input.samples[key]
    const id = key === 'canny-mapped' ? 'canny-ideas' : key
    const { data, error, meta } = sample.json
    const blocked = status === 'blocked'
    assert.deepEqual(
      [
        data.source.type,
        meta.offline,
        meta.uploaded,
        meta.complete,
        meta.planning.status,
        sample.code,
        error?.code,
        data.readiness.ready,
        data.inventory[field],
      ],
      [
        id,
        true,
        false,
        true,
        status,
        Number(blocked),
        blocked ? 'validation_failed' : undefined,
        blocked ? 0 : 2,
        count,
      ],
      'Inconsistent inspection example ' + key
    )
    if (id === 'featurebase' || id === 'canny-ideas')
      assert.equal(data.source.sha256, proof.fixtureDigests[id], 'Wrong example input for ' + key)
  }
}

function confirmBuilds({ builders }) {
  const sites = builders.docusaurus
  assert.deepEqual(
    sites.map((site) => site.name),
    ['tiny', 'formatted', 'docusaurus-201', 'docusaurus-210', 'docusaurus-219'],
    'Different Docusaurus projects'
  )
  for (const site of sites) {
    assert.equal(site.compiled, true, 'Unbuilt Docusaurus project')
    assert.match(site.sitemapSha256, /^[a-f0-9]{64}$/)
  }
  for (const run of runs.filter((r) => r.scenarios.some((s) => s.name === 'compiledtiny'))) {
    assert.deepEqual(
      run.scenarios.map(({ source }) => [source.project, source.stats.articles]),
      sites.map(({ name, pages }) => [name, pages]),
      'Compiled inputs differ from the builds'
    )
  }
  assert.deepEqual(
    builders.mintlify.map((s) => [s.name, s.pages, s.validated, s.brokenLinks]),
    [
      ['tiny', 2, true, 0],
      ['mintlify-202', size, true, 0],
      ['mintlify-211', size, true, 0],
    ],
    'Inconsistent Mintlify validation'
  )
}

function confirmOffline(input, version) {
  assert.equal(input.format, 2, 'Expected a coverage bundle with offline comparisons')
  confirmCatalog(input)
  confirmBuilds(input)
  assert.equal(input.runtimeInfo.rebuildSha256, packed, 'Rebuild mismatch')
  assert.equal(input.ci.sha256, packed, 'Wrong CI package')
  assert.equal(input.ci.version, version)
  assert.equal(input.ci.checks.length, 8, 'Missing CI checks')
  assert.equal(input.ci.failedOutput, 'error-envelope')
  // Keep failed web checks visible. A consistent disclosure can pass the
  // evidence check even when the wider application suite has failures.
  const { targeted, passed, shards } = input.web
  assert.equal(new Set(targeted.map((s) => s.file)).size, 24, 'Missing focused web tests')
  assert.equal(
    passed,
    targeted.reduce((sum, s) => sum + s.tests, 0),
    'Inconsistent focused web total'
  )
  assert.deepEqual(
    shards.map((s) => s.shard),
    Array.from({ length: 12 }, (_, i) => i + 1),
    'Missing web shard'
  )
  for (const s of shards) {
    assert.ok(
      [s.passed, s.failed, s.skipped, s.todo].every((c) => Number.isSafeInteger(c) && c >= 0)
    )
    assert.equal(s.total, s.passed + s.failed + s.skipped + s.todo, 'Inconsistent web shard total')
    assert.equal(
      s.failed,
      s.failures.reduce((n, f) => n + f.failed, 0),
      'Inconsistent web failures'
    )
  }
  const handoff = input.handoff
  assert.deepEqual(
    [
      handoff.sha256,
      handoff.version,
      handoff.workspaces,
      handoff.calls,
      handoff.distinct,
      handoff.transfers.length,
    ],
    [packed, version, 3, 108, 3000, 6],
    'Incomplete plan handoff'
  )
  assert.deepEqual(
    handoff.clients.map((c) => c.platform + '-' + c.arch),
    [clients[0], clients[2], clients[1]],
    'Missing handoff client'
  )
  for (const [index, row] of handoff.transfers.entries()) {
    const i = Math.floor(index / 2)
    const article = index % 2 === 1
    assert.deepEqual(
      row,
      {
        type: article ? 'markdown' : 'csv',
        sha256: proof.expanded.digests[article ? 200 : 0],
        writer: i,
        appliedBy: (i + 1) % 3,
        reader: (i + 2) % 3,
        stored: article
          ? { drafts: 500, links: 1000 }
          : { rows: 500, votes: 5505, historicalProfiles: 257 },
        queued: 3,
        stale: 2,
        refused: ['wrong_workspace', 'import_not_found', 'import_not_found'],
        repeated: 3,
        verified: 500,
        unchanged: 500,
      },
      'Unexpected plan handoff'
    )
  }
  const rehearsal = input.commandExamples
  assert.equal(rehearsal.sha256, packed, 'Wrong command examples package')
  assert.equal(rehearsal.version, version)
  const commands = rehearsal.results.map((c) => c.name)
  assert.equal(new Set(commands).size, 34, 'Incomplete command examples')
  assert.equal(commands.length, 34, 'Duplicate command example')
  for (const { name, example } of rehearsal.results) {
    assert.ok((example + ' ').startsWith('quackback ' + name + ' '), 'Mislabeled command example')
  }
  assert.deepEqual(
    rehearsal.results.filter((r) => r.terminal).map((r) => r.name),
    ['auth login', 'settings apply', 'settings undo', 'import apply'],
    'Missing interactive example'
  )
  const effects = new Map()
  for (const r of rehearsal.results) effects.set(r.effect, 1 + (effects.get(r.effect) ?? 0))
  assert.deepEqual(
    Object.fromEntries(effects),
    { offline: 5, 'local-write': 3, read: 20, write: 4, stage: 2 },
    'Incomplete command effects'
  )
  // The discovery suite checks help and, since preview 9, the entire API catalog
  // separately from the 34 examples. Keep both checks in the exact command set.
  const checksCatalog = version !== '0.1.0-preview.8'
  const expectedCommands = ['--help', ...commands]
  if (checksCatalog) expectedCommands.push('api list')
  expectedCommands.sort()
  for (const run of runs.filter((r) => r.scenarios.some((s) => s.name === 'discovery'))) {
    assert.deepEqual(Object.keys(run.commands).sort(), expectedCommands, 'Missing command coverage')
    if (checksCatalog) {
      assert.equal(run.commands['api list'].calls, 1, 'Expected one API catalog check')
    }
  }
  const clientVersions = ['v22.13.0', 'v22.22.2', 'v24.19.0', 'v25.2.1', 'v26.15.0']
  assert.deepEqual(
    input.unit.map((s) => s.version),
    clientVersions,
    'Missing Node tests'
  )
  const expectedTests = version === '0.1.0-preview.8' ? 86 : 100
  for (const s of input.unit) {
    assert.equal(s.passed, expectedTests, 'Incomplete installed-package tests')
    if (version !== '0.1.0-preview.8') {
      assert.equal(s.sha256, packed, 'Unit tests used another CLI')
      assert.deepEqual(
        [s.failed, s.skipped, s.todo],
        [0, 0, 0],
        'Incomplete installed-package tests'
      )
    }
  }
  assert.deepEqual(
    input.firstRun.map((s) => s.node),
    clientVersions,
    'Missing npm install'
  )
  for (const s of input.firstRun) {
    assert.equal(s.sha256, packed, 'Wrong npm package')
    assert.equal(s.version, version)
    assert.deepEqual(s.terminalWidths, [40, 80, 120])
    assert.equal(s.standaloneCommands, 5)
    assert.ok(s.checkedMap && s.checkedPipes && s.removed, 'Incomplete first run')
  }
  const guests = input.guestInstalls.map((s) => [s.platform, s.arch].join('-'))
  assert.deepEqual(guests.sort(), clients.slice(1), 'Missing guest install')
  for (const s of input.guestInstalls) {
    assert.equal(s.sha256, packed, 'Wrong guest package')
    assert.equal(s.version, version)
    assert.equal(s.shim, s.platform === 'win32' ? 'quackback.cmd' : 'quackback')
    assert.ok(s.verifiedPipeline && s.uninstalled && s.commands === 8, 'Incomplete guest install')
  }
  assert.deepEqual(
    input.browser.map((b) => b.browser),
    ['chromium', 'firefox', 'webkit'],
    'Missing browser run'
  )
  const [firstBrowser] = input.browser
  const transferCount = version === '0.1.0-preview.8' ? 24 : 25
  if (version !== '0.1.0-preview.8') {
    assert.ok(
      firstBrowser.checks.includes(
        'FBA-X-05 the CSV template downloads before the app scripts load'
      ),
      'Missing first-click CSV download'
    )
  }
  for (const b of input.browser) {
    assert.match(b.version, /^\d+(\.\d+)+$/)
    assert.match(b.playwright, /^\d+(\.\d+)+$/)
    assert.equal(b.sha256, packed, 'Browser run used another CLI')
    assert.deepEqual(
      [b.checks.length, b.cli.length, b.setup, b.expected, b.unexpected, b.skipped, b.flaky],
      [transferCount, 3, 1, transferCount + 4, 0, 0, 0],
      'Incomplete browser matrix'
    )
    assert.equal(new Set([...b.checks, ...b.cli]).size, transferCount + 3, 'Repeated browser case')
    assert.deepEqual(b.checks, firstBrowser.checks, 'Different transfer cases across browsers')
    assert.deepEqual(b.cli, firstBrowser.cli, 'Different CLI cases across browsers')
  }
  assert.ok(
    firstBrowser.cli.some((t) => t.includes('CLI and web CSV previews')),
    'Missing cross-importer preview'
  )
  const { linear, github, files } = input.trackerProof
  assert.deepEqual(files, recipeFiles, 'Different issue samples')
  assert.deepEqual([linear.columns, linear.rows], [29, 2], 'Unexpected Linear sample')
  assert.ok(
    Number.isSafeInteger(linear.headerMatches) && linear.headerMatches > 0,
    'Missing Linear header check'
  )
  assert.match(github.gh, /^\d+\.\d+\.\d+$/)
  assert.deepEqual(
    [github.schema, github.schemaSha256, github.queries, github.issues, github.selected],
    ['16.0.0', '50f341397d0141b476032a7d33f932a20f51cb65bdd3524e0f5b775a9d5b2bc7', 4, 4, 2],
    'Incomplete GitHub CLI conversion'
  )
  const sheet = input.spreadsheets
  assert.deepEqual(
    [sheet.files, sheet.cells, sheet.inferredIdsChanged],
    [10, 346, 2],
    'Missing spreadsheet control'
  )
  for (const [type, s] of Object.entries(sheetProfile)) {
    assert.equal(s.libreOffice, sheet.libreOffice)
    assert.deepEqual(
      sheet.inputs[type],
      { sha256: s.sourceSha256, cells: s.cells },
      'Wrong spreadsheet input'
    )
    for (const ext of ['xlsx', 'ods'])
      assert.equal(s.exports[ext].sha256, sheet.exports[ext][type], 'Unverified spreadsheet output')
  }
  const docs = input.vendorDocs
  assert.deepEqual(docs.versions, { '@readme/cli': '0.6.1', 'fern-api': '5.252.0' })
  assert.deepEqual(
    docs.projects.map((s) => [s.vendor, s.name, s.pages, s.sha256]),
    [
      ['readme', 'small', 2, proof.fixtureDigests.readme],
      ['readme', 'tree', 6, readmeTreeDigest()],
      ...[204, 213].map((i) => ['readme', 'readme-' + i, 500, proof.expanded.digests[i]]),
      ['fern', 'fern-small', 2, proof.fixtureDigests.fern],
      ...[206, 215].map((i) => ['fern', 'fern-' + i, 500, proof.expanded.digests[i]]),
    ],
    'Vendor inputs differ'
  )
  assert.deepEqual(
    docs.controls,
    ['ReadMe missing title', 'Fern broken link on final page'],
    'Missing vendor controls'
  )
  assert.deepEqual(docs.skipped, ['Fern published redirects'])
  const urls = [...new Set(catalog.flatMap((item) => item.references))]
  assert.deepEqual(
    input.referenceChecks.map((entry) => entry.url),
    urls,
    'Guide URLs differ'
  )
  assert.ok(
    input.referenceChecks.every((entry) => entry.status === 200),
    'Unreachable guide'
  )
  const known = new Map(runs.map(({ client: c }) => [[c.platform, c.arch].join('-'), c]))
  for (const group of [input.offline, input.formats]) {
    assert.equal(group.length, clients.length, 'Expected all offline clients')
    const targets = group.map(({ client: c }) => [c.platform, c.arch].join('-'))
    assert.deepEqual(new Set(targets), new Set(clients), 'Unexpected offline clients')
    for (const [i, report] of group.entries()) {
      assert.equal(report.sha256, packed, 'Wrong offline package')
      assert.equal(report.version, version)
      assert.deepEqual(report.client, known.get(targets[i]))
    }
  }
  for (const comparison of input.offline) {
    assert.equal(comparison.failed, 0)
    assert.equal(comparison.checked, comparison.results.length)
    assert.equal(comparison.checked, 249)
    const groups = {}
    const seen = new Set()
    for (const { ok, label, group, exit } of comparison.results) {
      assert.equal(ok, true, 'Failed CLI comparison')
      assert.ok([0, 1, 2].includes(exit))
      seen.add(group + '/' + label)
      groups[group] = (groups[group] ?? 0) + 1
    }
    assert.equal(seen.size, comparison.checked, 'Repeated CLI comparison')
    assert.deepEqual(groups, {
      onboarding: 20,
      guide: catalog.length,
      plain: 46,
      zip: 46,
      map: 23,
      timezone: 25,
    })
    assert.deepEqual(comparison.groups, groups)
    for (const { id } of catalog) assert.ok(seen.has('guide/' + id), 'Missing source guide ' + id)
    assert.deepEqual(
      comparison.results,
      input.offline[0].results,
      'Different CLI comparison results'
    )
  }
  for (const report of input.formats) {
    assert.equal(report.items.length, 54, 'Missing file formats')
    assert.equal(new Set(report.items.map((i) => i.label)).size, 54, 'Duplicate file formats')
    let rows = 0
    for (const item of report.items) {
      const counts =
        item.reader === 'csv'
          ? [157, 23, 1466]
          : item.label.endsWith(' 151')
            ? [151, 22, 1385]
            : [100000, 10000, 950000]
      assert.deepEqual([item.records, item.review, item.votes], counts, 'Wrong format counts')
      assert.match(item.inputSha256, /^[a-f0-9]{64}$/)
      rows += item.records
    }
    assert.equal(rows, 307989)
    assert.deepEqual(report.items, input.formats[0].items, 'Cross-client file results differ')
  }
}

const seen = new Set()
const checksBySuite = new Map()
let version
const summary = { sha256: packed, reports: [], checks: 0, workspaces: 0, calls: 0, apiCalls: 0 }
for (const r of runs) {
  assert.ok(
    r.schemaVersion === 1 && !r.partial && Date.parse(r.completed) >= Date.parse(r.started),
    'Incomplete test report'
  )
  assert.equal(r.sha256, packed, 'CLI package digest mismatch')
  version ??= r.version
  assert.equal(r.version, version)
  assert.deepEqual(r.skipped, [])
  assert.equal(r.failed, 0)
  const rows = new Map(r.scenarios.map((s) => [s.name, s]))
  const base = Object.keys(names).find(
    (k) => names[k].length === rows.size && names[k].every((n) => rows.has(n))
  )
  assert.ok(base && rows.size === r.scenarios.length, 'Expected a full suite with unique scenarios')
  const suite = r.upgrades ? 'upgrade' : base
  if (r.upgrades) {
    assert.equal(base, 'standard')
    confirmUpgrades(r)
  }
  const target = [r.client.platform, r.client.arch].join('-')
  const key = suite + '/' + target
  assert.ok(!seen.has(key), 'Duplicate report ' + key)
  if (values.complete && suite === 'platforms') {
    for (const test of ['legacy', 'legacyvalidation', 'legacypages']) {
      const { legacyRuntime, legacyCalls } = rows.get(test).source
      assert.ok(legacyCalls > 0 && legacyRuntime, 'Missing legacy runtime evidence')
      assert.equal(
        [legacyRuntime.platform, legacyRuntime.arch].join('-'),
        target,
        'Legacy runtime did not match client. Set CLI_QA_LEGACY_BUN for guest runtimes.'
      )
    }
  }
  seen.add(key)
  const checks = r.scenarios.flatMap((s) => s.checks)
  assert.ok(r.scenarios.every((s) => s.checks.length > 0) && checks.every((c) => c.ok === true))
  const cases = r.scenarios.map((s) => [s.name, s.checks.map((c) => c.title)])
  if (checksBySuite.has(suite))
    assert.deepEqual(
      cases,
      checksBySuite.get(suite),
      'Different checks across clients for ' + suite
    )
  else checksBySuite.set(suite, cases)
  assert.equal(r.passed, checks.length)
  // The profiles scenario switches credentials between two workspaces.
  assert.equal(r.workspaces, rows.size + Number(rows.has('profiles')))
  for (const counter of ['calls', 'apiCalls']) {
    assert.equal(
      r[counter],
      r.scenarios.reduce((sum, row) => sum + row[counter], 0)
    )
    summary[counter] += r[counter]
  }
  const byCommand = Object.values(r.commands)
  assert.equal(
    byCommand.reduce((n, c) => n + c.calls, 0),
    r.calls,
    'Command call counts differ'
  )
  for (const c of byCommand)
    assert.ok(
      Number.isSafeInteger(c.calls) &&
        c.calls > 0 &&
        [c.medianMs, c.p95Ms, c.maxMs].every((ms) => Number.isFinite(ms) && ms >= 0) &&
        c.medianMs <= c.p95Ms &&
        c.p95Ms <= c.maxMs,
      'Invalid command timings'
    )
  confirmInputs(base, rows)
  summary.checks += checks.length
  summary.workspaces += r.workspaces
  summary.reports.push({ suite, target, node: r.client.node, checks: checks.length })
}
if (values.complete) {
  for (const s of ['standard', 'upgrade']) assert.ok(seen.has(s + '/linux-x64'), 'Missing ' + s)
  for (const s of [
    'platforms',
    'published',
    'compiled',
    'sheets',
    'recipes',
    'rollback',
    'scale',
  ]) {
    for (const p of clients) assert.ok(seen.has(s + '/' + p), 'Missing ' + s + ' on ' + p)
  }
  if (values.bundle) confirmOffline(input, version)
}
const result = { ...summary, version }
if (values.bundle)
  assert.deepEqual(input.summary, result, 'Evidence summary differs from verified runs')
console.log(JSON.stringify(result, null, 2))
