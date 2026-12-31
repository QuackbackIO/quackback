import { lstat } from 'node:fs/promises'
import { resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { Review } from './article'
import { collect } from './collect'
import { convert, save } from './convert'
import { startProgress } from './progress'

const usage =
  'Usage: bun --no-env-file apps/web/scripts/docusaurus-export/index.ts [--out <new-directory>] [--locale en] [--link-media] [--describe-embedded-images] [--progress | --no-progress]'

async function stdin() {
  if (process.stdin.isTTY)
    console.error('Enter the HTTPS root on standard input, then press Ctrl+D.')
  return Bun.stdin.text()
}

export async function exportCommand(args: string[], readRoot = stdin, loadSite = collect) {
  const { values } = parseArgs({
    args,
    options: {
      out: { type: 'string' },
      locale: { type: 'string', default: 'en' },
      'link-media': { type: 'boolean' },
      'describe-embedded-images': { type: 'boolean' },
      progress: { type: 'boolean' },
      'no-progress': { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  })
  if (values.help)
    return {
      code: 0,
      output:
        usage +
        '\n' +
        [
          'Read one public HTTPS documentation root from stdin. Only copy a site you have permission to read.',
          'Print aggregate checks by default. Nothing is uploaded to a workspace.',
          '--out saves Markdown under articles/ and a private review.json in a new local directory.',
          '--link-media keeps media as links to their original URLs.',
          '--describe-embedded-images replaces embedded images with marked descriptions when alternative text is available.',
          'Progress goes to stderr on terminals. Use --progress for logs or --no-progress to hide it.',
          'Exit 11 means the selection needs review. Exit 1 means the export could not finish.',
        ].join('\n'),
    }

  if (values.progress && values['no-progress']) throw new Review('usage')
  if (values.out === '' || !/^[a-z]{2,3}(-[a-z0-9]{2,8})*$/i.test(values.locale!))
    throw new Review('usage')
  const folder = values.out ? resolve(values.out) : undefined
  if (folder) {
    try {
      await lstat(folder)
      throw new Review('destination_exists')
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e
    }
  }
  const root = (await readRoot()).trim()
  if (!root || root.length > 1024) throw new Review('invalid_root')
  const progress = startProgress(values['no-progress'] ? false : values.progress)
  let data: ReturnType<typeof convert>
  try {
    const snapshot = await loadSite(root, undefined, undefined, progress?.report)
    progress?.report({ stage: 'converting', count: snapshot.pages.length })
    data = convert(snapshot, {
      locale: values.locale!,
      linkMedia: values['link-media'] ?? false,
      describeEmbeddedImages: values['describe-embedded-images'] ?? false,
    })
    if (folder) {
      progress?.report({ stage: 'saving', count: data.stats.articles })
      await save(folder, data)
    }
    progress?.report({ stage: 'done', articles: data.stats.articles, skipped: data.stats.skipped })
  } finally {
    progress?.stop()
  }
  const s = data.stats
  const review = !!(
    s.skipped ||
    s.retained ||
    s.media ||
    s.descriptions ||
    s.flattenedCells ||
    s.disclosures ||
    s.loweredHeadings ||
    s.simplifiedInlineCode ||
    s.unwrappedLists
  )
  const output = JSON.stringify({ ...s, saved: !!folder, needsReview: review })
  const warning = review
    ? folder
      ? 'Check review.json for skipped pages, media, formatting changes and original links. Use only articles/ as the CLI input.'
      : 'No files saved. Review the counts before using --out with a new private directory.'
    : undefined
  return { code: review ? 11 : 0, output, warning }
}

if (import.meta.main) {
  exportCommand(process.argv.slice(2))
    .then((result) => {
      console.log(result.output)
      if (result.warning) console.error(result.warning)
      process.exitCode = result.code
    })
    .catch((e) => {
      console.error(
        'Export stopped (' +
          (e instanceof Review ? e.message : 'read_or_write_error') +
          '). Check access, scope and the new destination directory.'
      )
      console.error(usage)
      process.exitCode = 1
    })
}
