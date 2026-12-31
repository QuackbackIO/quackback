// Copy ONLY the generated test projects to a new sandbox. Never install a
// package.json from an input directory or execute a customer's configuration.
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'

const fixtures = fileURLToPath(new URL('./fixtures/', import.meta.url))
const [input, output] = process.argv.slice(2)
if (!input || !output) throw Error('Supply the output of generate-inputs.mjs and a new directory.')
const root = resolve(output)
await mkdir(root, { mode: 0o700 })
const siteDependencies = {
  '@docusaurus/core': '3.10.2',
  '@docusaurus/preset-classic': '3.10.2',
  '@mdx-js/react': '3.1.1',
  react: '19.2.4',
  'react-dom': '19.2.4',
}
const manifest = (dependencies) =>
  JSON.stringify({ private: true, name: 'qb-verify-synthetic', dependencies }) + '\n'
async function emit(dest, name, value) {
  const path = join(dest, name)
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, value, { flag: 'wx' })
}

async function copy(src, dest, local = '') {
  for (const entry of await readdir(join(src, local), { withFileTypes: true })) {
    const path = join(local, entry.name)
    if (entry.isDirectory()) {
      assert.ok(['docs', 'src', 'src/pages'].includes(path.replaceAll('\\', '/')))
      await copy(src, dest, path)
    } else {
      assert.ok(
        entry.isFile() &&
          /^(docusaurus\.config\.js|sidebars\.js|src\/pages\/index\.js|docs\.json|(?:docs\/)?[a-z0-9-]+\.mdx?)$/.test(
            path.replaceAll('\\', '/')
          ),
        'Unexpected project input'
      )
      await emit(dest, path, await readFile(join(src, path)))
    }
  }
}
const site = join(root, 'site'),
  mint = join(root, 'mint')
await emit(site, 'package.json', manifest(siteDependencies))
await emit(mint, 'package.json', manifest({ mint: '4.3.174' }))
for (const key of ['tiny', 'docusaurus-201', 'docusaurus-210', 'docusaurus-219']) {
  const source = key === 'tiny' ? join(fixtures, 'docusaurus') : join(input, key)
  await copy(source, join(site, key))
  await emit(site, key + '/package.json', manifest(siteDependencies))
}
for (const key of ['tiny', 'mintlify-202', 'mintlify-211']) {
  const source = key === 'tiny' ? join(fixtures, 'mintlify') : join(input, key)
  await copy(source, join(mint, key))
}

// Exercise editor-sensitive constructs and cross-links on a generated site
// above the direct website reader's limit. No remote assets are downloaded.
const guide = Array.from({ length: 32 }, (_, i) => (i === 0 ? 'start' : 'guide-' + i))
const extra = join(site, 'formatted')
for (const name of ['docusaurus.config.js', 'src/pages/index.js'])
  await emit(extra, name, await readFile(join(fixtures, 'docusaurus', name)))
await emit(extra, 'sidebars.js', 'export default ' + JSON.stringify({ guide }) + '\n')
await emit(extra, 'package.json', manifest(siteDependencies))
for (const [i, slug] of guide.entries()) {
  const next = guide[(i + 1) % guide.length]
  const text = [
    '# Field guide ' + i,
    '',
    'Use [the next page](./' +
      next +
      '.mdx#review) to check **Step ' +
      i +
      '** or [the example](https://example.org/guide/' +
      i +
      ').',
    '',
    '1. Read this sample.',
    '',
    '   ```js',
    '   function sample' + i + '() {',
    '     return "<value>"',
    '   }',
    '   ```',
    '',
    '2. Keep the exact spacing.',
    '',
    '## Chapter',
    '',
    '### Notes',
    '',
    '#### Review',
    '',
    '<details>',
    '<summary>Show row details</summary>',
    '',
    'The entry uses `a_b`, a quoted name and Café ' + i + '.',
    '',
    '</details>',
    '',
    '| Key | Result |',
    '| --- | --- |',
    '| Example | Shown |',
    '| Identifier | ' + i + ' |',
    '',
    '![Diagram ' + i + '](https://images.example.org/guide-' + i + '.png)',
    '',
  ]
  await emit(extra, 'docs/' + slug + '.mdx', text.join('\n'))
}
console.log('Prepared five Docusaurus projects and three Mintlify projects.')
