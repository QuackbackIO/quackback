import assert from 'node:assert/strict'
import { readFile, readdir, writeFile } from 'node:fs/promises'
import { join, relative, sep } from 'node:path'

export async function packedFixture(dir, path, level = 6) {
  // Only live test runs generate ZIPs. Keep the offline verifier standalone.
  const { zipSync } = await import('fflate')
  const files = {}
  const visit = async (folder) => {
    for (const entry of await readdir(folder, { withFileTypes: true })) {
      const file = join(folder, entry.name)
      if (entry.isDirectory()) await visit(file)
      else {
        assert.ok(entry.isFile())
        files[relative(dir, file).split(sep).join('/')] = await readFile(file)
      }
    }
  }
  await visit(dir)
  await writeFile(path, zipSync(files, { level, mtime: new Date(2024, 0, 1) }), { flag: 'wx' })
}
