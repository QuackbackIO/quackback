import { build } from 'esbuild'
import { spawnSync } from 'node:child_process'
import { chmod, copyFile, readFile, readdir, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'

const sha =
  process.env.GITHUB_SHA ||
  spawnSync('git', ['rev-parse', '--verify', 'HEAD'], { encoding: 'utf8' }).stdout?.trim()
const commit = sha?.slice(0, 12) || 'unknown'

// Ship a single Node executable. An npm install of the tarball needs no
// compiler, workspace, postinstall script, or runtime packages.
const outfile = resolve(process.argv[2] ?? 'dist', 'quackback.js')
const { metafile } = await build({
  entryPoints: ['src/index.ts'],
  platform: 'node',
  define: { __CLI_COMMIT__: JSON.stringify(commit) },
  target: 'node22.13',
  format: 'esm',
  bundle: true,
  // Omit esbuild's source comments and CommonJS path labels. Dependency
  // symlinks may resolve outside the checkout. Preserve function names.
  minifyWhitespace: true,
  minifyIdentifiers: true,
  keepNames: true,
  metafile: true,
  banner: {
    js: '#!/usr/bin/env node\nimport {createRequire as __createRequire} from "node:module";const require=__createRequire(import.meta.url);',
  },
  outfile,
})
await chmod(outfile, 0o755)
const packages = new Set()
for (const file of Object.keys(metafile.inputs)) {
  const match = /^(.*node_modules\/(?:@[^/]+\/)?[^/]+)\//.exec(file)
  if (match) packages.add(resolve(match[1]))
}
const licenses = []
for (const path of packages) {
  const pkg = JSON.parse(await readFile(resolve(path, 'package.json'), 'utf8'))
  const name = (await readdir(path)).find((f) => /^licen[sc]e(?:-mit)?(?:\.(?:txt|md))?$/i.test(f))
  if (!name) throw Error('Missing license file for ' + pkg.name)
  licenses.push(
    pkg.name + ' ' + pkg.version + '\n' + (await readFile(resolve(path, name), 'utf8')).trim()
  )
}
await copyFile('LICENSE', resolve(dirname(outfile), 'LICENSE'))
await writeFile(
  resolve(dirname(outfile), 'THIRD_PARTY_NOTICES.txt'),
  licenses.sort().join('\n\n') + '\n'
)
