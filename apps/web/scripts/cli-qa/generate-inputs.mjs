// Emit the same deterministic selections as --scale 200 --mix so a second,
// independent parser can verify the exact bytes identified in a QA report.
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { size, postBatch, articleBatch, postType, articleType } from './scale-inputs.mjs'
import { bulkInput } from './bulk-inputs.mjs'
import { projectSample, projects } from './project-samples.mjs'

const folder = process.argv[2]
if (!folder) throw Error('Supply a new output directory.')
await mkdir(folder)
for (const type of Object.keys(projects)) await projectSample(join(folder, type + '-project'), type)
const batches = []
async function selection(kind, start) {
  const type = kind === 'post' ? postType(start, true) : articleType(start, true)
  const path = type + '-' + batches.length
  const fn = kind === 'post' ? postBatch : articleBatch
  await fn(join(folder, path), type, start)
  batches.push({ path, type, kind, start })
}
for (let start = 0; start < 100000; start += size) await selection('post', start)
for (let start = 0; start < 10000; start += size) await selection('article', start)
await selection('post', 0)
await selection('post', 99501)
await selection('article', 0)
await writeFile(join(folder, 'selections.json'), JSON.stringify(batches) + '\n', { flag: 'wx' })
for (const type of ['intercom', 'zendesk', 'helpscout', 'crisp', 'html', 'people']) {
  await bulkInput(type, join(folder, type))
}
