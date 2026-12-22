// A complete category tree for both the vendor's linter and Quackback.
// Deliberately do not put the category or page names in alphabetical order.
import { createHash } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

const example = {
  '_order.yaml': ['Guides', 'Examples'],
  'Guides/_order.yaml': ['welcome', 'topics', 'finish'],
  'Guides/topics/_order.yaml': ['try-it', 'details'],
  'Examples/_order.yaml': ['sample'],
  'Guides/welcome.md': ['Welcome', 'Start with the [topics](topics/index.md).'],
  'Guides/topics/index.md': ['Topics', 'Choose a [task](try-it.md).'],
  'Guides/topics/try-it.md': ['Try it', 'See the [details](details.md).'],
  'Guides/topics/details.md': ['Details', 'Read this first.'],
  'Guides/finish.md': ['Finish', 'You have finished.'],
  'Examples/sample.md': ['Example', 'Return to the [guide](../Guides/welcome.md).'],
}
export const readmeTitles = ['Welcome', 'Topics', 'Try it', 'Details', 'Finish', 'Example']

function* files() {
  for (const name of Object.keys(example).sort()) {
    const values = example[name]
    const text = name.endsWith('.yaml')
      ? values.map((item) => '- ' + item + '\n').join('')
      : '---\ntitle: ' + values[0] + '\nhidden: false\n---\n\n' + values[1] + '\n'
    yield [name, Buffer.from(text)]
  }
}

export function readmeTreeDigest() {
  const hash = createHash('sha256')
  for (const [name, raw] of files()) hash.update(JSON.stringify([name, raw.length])).update(raw)
  return hash.digest('hex')
}

export async function readmeSample(dir) {
  for (const [name, raw] of files()) {
    const file = join(dir, name)
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, raw, { flag: 'wx' })
  }
  return readmeTreeDigest()
}
