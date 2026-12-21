import { helpExports } from './help-exports'
import catalog from './catalog.json'
import { Problem, type Result, table, usage } from '../result'

export const websiteSources = ['website', 'docusaurus', 'mintlify'] as const
export const feedbackSources = [
  'csv',
  'intermediate',
  'canny',
  'canny-ideas',
  'featurebase',
  'uservoice',
  'productboard',
  'json',
]
export const docSources = [
  'markdown',
  'docusaurus',
  'mintlify',
  'gitbook',
  'readme',
  'mkdocs',
  'fern',
  'html',
  'notion',
  'confluence',
]
export const inventoryOnly = [...helpExports, 'people', 'quackback', 'html']
export const localSources = [...new Set([...feedbackSources, ...docSources, ...inventoryOnly])]
export function transferMode(id: string) {
  if (inventoryOnly.includes(id)) return 'inventory_only'
  if (feedbackSources.includes(id)) return 'posts'
  if (docSources.includes(id) || id === 'website') return 'draft_articles'
  return null
}
export const aliases: Record<string, string> = {
  md: 'markdown',
  mdx: 'markdown',
  jsonl: 'json',
  ndjson: 'json',
  'canny-classic': 'canny',
  workspace: 'quackback',
  'help-scout': 'helpscout',
  'user-voice': 'uservoice',
}
export function sourceName(key: string) {
  const name = key.trim().toLowerCase()
  return Object.hasOwn(aliases, name) ? aliases[name]! : name
}

export function localSource(key: string): string {
  const name = sourceName(key)
  if (localSources.includes(name)) return name
  const entry = catalog.find((item) => item.id === name)
  if (!entry)
    throw new Problem('invalid_usage', 'Unknown format for --from.', 2, {
      hint: 'Run quackback import sources --search inspect to list the formats for local files.',
      helpArgs: ['import', 'sources', '--search', 'inspect', '--json'],
    })

  // Only use identifiers from the catalogue in commands. The input may be private.
  const message =
    entry.id === 'zip'
      ? 'Pass the ZIP file as the source. Leave out --from zip.'
      : entry.id === 'website'
        ? 'Local inspection requires a file or folder. A website URL needs a separate import plan.'
        : `The CLI cannot inspect ${entry.name} exports directly.`
  throw new Problem('invalid_usage', message, 2, {
    hint: `Run quackback guide import ${entry.id} to see how to prepare the source.`,
    helpArgs: ['guide', 'import', entry.id, '--json'],
  })
}

export function sourceGuide(selector: string | undefined, search?: string): Result {
  const terms = (search ?? '').toLowerCase().split(/\s+/).filter(Boolean)
  const key = selector ? sourceName(selector) : null
  const entries = catalog
    .map((c) => ({
      ...c,
      transfer: transferMode(c.id),
      website: websiteSources.some((s) => s === c.id),
      support: localSources.includes(c.id)
        ? 'inspect'
        : c.id === 'zip'
          ? 'container'
          : c.id === 'website'
            ? 'plan'
            : 'guide',
    }))
    .filter((c) => {
      if (key && key !== c.id) return false
      const description = [c.id, c.name, c.group, c.input, c.transfer, c.support]
        .join(' ')
        .toLowerCase()
        .replaceAll('_', ' ')
      return terms.every((term) => description.includes(term.replaceAll('_', ' ')))
    })
  if (key && entries.length === 0)
    throw new Problem(
      'unknown_source',
      'No matching guide. Use quackback guide import or search by task.',
      2
    )
  if (!key)
    return {
      data: entries,
      meta: { offline: true },
      human: [
        'Import sources · ' + entries.length,
        'inspect = local files   plan = website discovery   container = ZIP',
        'guide = instructions only   transfer = eligible output after review',
        table(
          entries.map((c) => ({
            source: c.id,
            support: c.support,
            transfer:
              c.transfer?.replaceAll('_', ' ') ?? (c.support === 'container' ? 'by contents' : '—'),
            name: c.name,
          })),
          ['source', 'support', 'transfer', 'name']
        ),
        'Run quackback guide import <source> for file requirements and limitations.',
      ].join('\n'),
    }
  const item = entries[0]!
  const next =
    item.support === 'inspect'
      ? ['import', 'inspect', './export', '--from', item.id]
      : item.support === 'container'
        ? ['import', 'inspect', './export.zip']
        : null
  return {
    data: item,
    meta: { offline: true, next },
    human: [
      item.name + ' · ' + item.group,
      '',
      'Collect  ' + item.request,
      'Review   ' + item.check,
      '',
      next
        ? 'Local inspection\n  quackback ' + next.join(' ')
        : item.website
          ? 'Public website. Discovery runs only during an authenticated server plan.'
          : 'Guide only. No dedicated reader or live connector. Use a mapped CSV, Markdown or HTML export if applicable.',
      ...(next && (item.transfer === 'posts' || item.transfer === 'draft_articles')
        ? [
            item.transfer === 'posts'
              ? 'Transfer  New posts on an existing board. Comments and individual votes stay out of this import.'
              : 'Transfer  Unpublished drafts in one existing category. Resolve links and assets before planning.',
            'Generate a mapping\n  quackback ' + next.join(' ') + ' --write-map mapping.json',
            'After editing the mapping\n  quackback import plan ./export --from ' +
              item.id +
              ' --map mapping.json --out plan.json',
          ]
        : []),
      ...(item.website
        ? [
            'Server discovery · up to 25 static paths, drafts only\n  quackback import plan https://docs.example.org/ --from ' +
              item.id +
              ' --map articles.json --report urls.json --out plan.json',
            'Map fields · version 1, permanent source name, empty columns, targetCategoryId and authorId.',
          ]
        : []),
      ...(item.transfer === 'inventory_only'
        ? ['Inventory only. No upload or account changes are available for this selection.']
        : []),
      ...(helpExports.includes(item.id)
        ? ['Choose local JSON or JSON Lines. A response listing titles alone is incomplete.']
        : []),
      ...(item.id === 'crisp'
        ? [
            'Join each path and locale with its content and metadata. Include legacy_id where available.',
          ]
        : []),
      ...(item.transfer === 'posts' || item.transfer === 'draft_articles'
        ? ['Planning requires workspace access. Review the plan before applying it.']
        : []),
      ...item.references,
    ].join('\n'),
  }
}

export function guide(topic?: string, source?: string, search?: string): Result {
  if (!topic)
    return {
      data: { topics: ['import'] },
      human:
        'Use quackback commands --search "<task>" for available commands.\nUse quackback guide import to choose a source. Inspect files locally before planning changes.',
    }
  if (topic !== 'import') usage('Available guide: quackback guide import [source].')
  return sourceGuide(source, search)
}
