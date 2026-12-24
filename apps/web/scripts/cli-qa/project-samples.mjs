import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

// Two static docs projects in mixed repositories. Each contains files whose
// body text must never appear in a transfer. The landing page sorts last.
const omit = '# Unrelated\n\nEXCLUDED_BODY\n'
export const gitbookSite = `site:
  title: Practice site
  structure:
    - type: space
      key: space-guides
      title: Guides
      path: guides
      default: true
      content:
        directory: ./space
`
export const extraSpace = `    - type: space
      key: space-rest
      title: Reference
      path: reference
      content:
        directory: ./api
`

export const projects = {
  gitbook: {
    'gitbook-docs.yaml': gitbookSite,
    'space/.gitbook.yaml':
      'root: ./manual/\nstructure:\n  readme: overview.md\n  summary: guide.md\n',
    'space/manual/guide.md': '# Contents\n\n* [Start](overview.md)\n* [Next](details.md)\n',
    'space/manual/overview.md': '# Start\n\nTry [this](details.md).\n',
    'space/manual/details.md': '# Details\n\nGo [back](/overview.md).\n',
    'space/internal.md': omit,
    'README.md': omit,
  },
  mkdocs: {
    'mkdocs.yml': `site_name: Practice
docs_dir: manual
exclude_docs: |
  *.tmp.md
  !/details.tmp.md
draft_docs: |
  proposals/**
nav:
  - Home: index.md
  - Details: details.tmp.md
`,
    'manual/index.md':
      '# Start\n\n## Overview & Info\n\n## Overview Info\n\nTry [this](details.tmp.md#faq-tips_1).\n',
    'manual/details.tmp.md':
      '# Details\n\n## FAQ & Tips\n\n## FAQ Tips\n\nGo [back](index.md#overview-info).\n',
    'manual/internal.tmp.md': omit,
    'manual/proposals/prototype.md': omit,
    'manual/.local/secrets.md': omit,
    'manual/templates/layout.md': omit,
    'README.md': omit,
  },
}

export async function projectSample(dir, type) {
  for (const [name, text] of Object.entries(projects[type])) {
    const file = join(dir, name)
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, text, { flag: 'wx' })
  }
}
