import assert from 'node:assert/strict'
import { rename } from 'node:fs/promises'
import { join } from 'node:path'
import { bulkInput } from './bulk-inputs.mjs'
import { packedFixture } from './packed-fixture.mjs'

const expected = {
  intercom: {
    articles: 2500,
    versions: 3750,
    locales: 2,
    joinedReferences: 1250,
    published: 2500,
    drafts: 1250,
    restrictedVersions: 1250,
    unpublishedChanges: 1250,
    publicUrls: 2500,
  },
  zendesk: {
    articles: 2500,
    versions: 5000,
    locales: 2,
    joinedReferences: 2500,
    published: 2500,
    drafts: 2500,
    restrictedVersions: 2500,
    outdatedVersions: 2500,
    publicUrls: 5000,
  },
  helpscout: {
    articles: 2500,
    versions: 2500,
    joinedReferences: 2500,
    published: 2500,
    publicUrls: 2500,
  },
  crisp: {
    articles: 2500,
    versions: 5000,
    locales: 2,
    hiddenVersions: 2500,
    drafts: 2500,
    published: 2500,
    publicUrls: 2500,
    unknownAudience: 5000,
  },
  people: { people: 40000, companies: 10000, memberships: 50000, ignoredAccessFields: 40000 },
  html: { articles: 5000, internalLinks: 5000 },
}
async function exercise(w, type) {
  const dir = join(w.dir, type)
  const proof = { type, kind: 'inventory' }
  await bulkInput(type, dir)
  const local = (path, code = 0) =>
    w.cli(['import', 'inspect', path, '--from', type], { key: null, code })
  await w.check('Large local inventory matches independent totals for files and ZIP', async () => {
    const { data, meta } = await local(dir)
    assert.equal(meta.planning.status, 'inventory_only')
    for (const [k, v] of Object.entries(expected[type])) assert.equal(data.inventory[k], v, k)
    if (type === 'people') assert.equal(data.coverage.uniqueMemberships, 50000)
    const archive = join(w.dir, 'bulk.zip')
    await packedFixture(dir, archive)
    const zipped = await local(archive)
    for (const k of ['source', 'inventory', 'issueCounts', 'mappings', 'readiness'])
      assert.deepEqual(zipped.data[k], data[k])
    Object.assign(proof, {
      inventory: data.inventory,
      sha256: data.source.sha256,
      issues: data.issueCounts,
    })
  })
  if (['intercom', 'helpscout'].includes(type)) {
    await w.check('An omitted page in the middle of the export is detected', async () => {
      await rename(join(dir, 'list-10.json'), join(w.dir, 'withheld.json'))
      const { data, meta } = await local(dir, 11)
      assert.equal(meta.complete, false)
      assert.equal(data.issueCounts.missing_pages, 1)
      if (type === 'intercom') assert.equal(data.issueCounts.missing_articles, 1)
      proof.detectedGap = true
    })
  }
  return proof
}
export const bulk = Object.fromEntries(
  Object.keys(expected).map((type) => ['bulk' + type, (w) => exercise(w, type)])
)
