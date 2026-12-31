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
  tsv: 'csv',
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

function websiteInspectionError(fromOption = false): never {
  throw new Problem(
    'invalid_usage',
    fromOption
      ? 'Remove --from website to check local files and folders offline.'
      : 'This command checks local files and folders. To stay offline, inspect a local export.',
    2,
    {
      hint: 'For a public site, run quackback guide import website. Website planning uses your workspace server.',
      helpArgs: ['guide', 'import', 'website', '--json'],
    }
  )
}

export function localSource(source: string, key?: string): string | undefined {
  // A URL still needs a local export even if --from website was also set.
  if (/^[a-z][a-z\d+.-]*:\/\//i.test(source)) websiteInspectionError()
  if (key === undefined) return
  const name = sourceName(key)
  if (localSources.includes(name)) return name
  if (name === 'website') websiteInspectionError(true)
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
      : `The CLI cannot inspect ${entry.name} exports directly.`
  throw new Problem('invalid_usage', message, 2, {
    hint: `Run quackback guide import ${entry.id} to see how to prepare the source.`,
    helpArgs: ['guide', 'import', entry.id, '--json'],
  })
}

// A file format does not tell us which records the destination can preserve.
// Only offer a conversion when the destination matches the source.
function preparationAdvice(item: (typeof catalog)[number]): string {
  switch (item.group) {
    case 'Support history':
      return 'The CLI cannot recreate support conversations. Keep tickets, private notes, customer messages and attachments in the original archive. Do not convert them to feedback posts.'
    case 'Customers and companies':
      return 'The CLI cannot create customer accounts or company records from this export. For a local inventory of people and companies, run quackback guide import people. Keep private fields out of feedback posts.'
    case 'Changelog and release history':
      return 'The CLI cannot recreate release history. Keep the original archive, including drafts, dates and audience restrictions. Do not convert releases to feedback posts.'
    case 'Status pages and incidents':
      return 'The CLI cannot recreate incident history. Keep the original timeline and service IDs in the archive. Keep subscriber lists separate.'
    case 'Documentation and help centers':
      return 'For draft articles, export the approved pages as static Markdown. Run quackback guide import markdown. Check access restrictions, links and attachments before planning.'
    case 'Feedback and roadmaps':
      return 'For new feedback posts, prepare a CSV of unrestricted posts. Run quackback guide import csv. Check board visibility first. Keep private data, comments and individual votes separate.'
    case 'Product work and community':
      return 'The CLI cannot preserve the original conversations or permissions. Keep the original archive. Only prepare a separate feedback CSV for content approved for the target board. Run quackback guide import csv.'
    default:
      if (item.id === 'spreadsheet')
        return 'Export each sheet as CSV or TSV. If you already have a TSV file, inspect it directly with quackback import inspect posts.tsv. For a local customer inventory, run quackback guide import people.'
      if (item.id === 'documents')
        return 'For draft articles, convert the approved pages to static Markdown and run quackback guide import markdown.'
      return 'This source cannot be transferred directly. Keep the original files. For draft articles, prepare the page content as static Markdown and run quackback guide import markdown.'
  }
}

function websiteExample(adapter: string) {
  return {
    instructions:
      'Use an authorized public HTTPS site. The workspace server checks up to 25 static paths. No articles are published.',
    mapping: {
      version: 1,
      source: 'docs:replace-me',
      columns: {},
      targetCategoryId: '<category-id>',
      authorId: '<member-id>',
    },
    setup:
      'Save the mapping as articles.json. Keep the field names. Replace docs:replace-me with docs: followed by a unique, permanent name for this site. Set the targetCategoryId value to an ID from quackback categories list. Set the authorId value to a human teammate ID from quackback members list.',
    example:
      'quackback import plan https://docs.example.org/ --from ' +
      adapter +
      ' --map articles.json --report urls.json --out plan.json',
    files:
      'urls.json contains the URL inventory. A successful plan also saves the private review in plan.json. Check both files. Run quackback import apply --help to see how to create drafts from the plan.',
  }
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
  const guidance =
    item.support === 'guide'
      ? preparationAdvice(item)
      : item.id === 'html'
        ? 'HTML inspection is local only. For draft articles, convert the pages to Markdown and run quackback guide import markdown.'
        : item.id === 'notion' || item.id === 'confluence'
          ? 'For draft articles, select static Markdown pages. HTML pages and database tables need a separate review.'
          : undefined
  const websitePlan = item.website ? websiteExample(item.id) : undefined
  const next =
    item.support === 'inspect'
      ? ['import', 'inspect', './export', '--from', item.id]
      : item.support === 'container'
        ? ['import', 'inspect', './export.zip']
        : null
  return {
    data: { ...item, guidance, websitePlan },
    meta: { offline: true, next },
    human: [
      item.name + ' · ' + item.group,
      '',
      ...(item.support === 'guide' && guidance
        ? ['Guide only. The CLI does not import this source.', guidance, '']
        : []),
      (item.support === 'guide' ? 'Archive  ' : 'Collect  ') + item.request,
      'Review   ' + item.check,
      ...(next ? ['', 'Local inspection\n  quackback ' + next.join(' ')] : []),
      ...(item.support === 'plan'
        ? ['', 'Public website. Discovery runs only during an authenticated server plan.']
        : []),
      ...(item.support !== 'guide' && guidance ? [guidance] : []),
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
      ...(websitePlan
        ? [
            '',
            websitePlan.instructions,
            websitePlan.setup,
            JSON.stringify(websitePlan.mapping, null, 2),
            'Replace the example URL with your documentation URL.',
            '  ' + websitePlan.example,
            websitePlan.files,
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
        ? [
            'Planning requires workspace access. Review the plan before applying it. With --yes, select the same workspace using --profile, QUACKBACK_PROFILE or the URL and key pair.',
          ]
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
        'Use quackback commands --search "<task>" for available commands.\nUse quackback guide import to choose a source. Inspect files locally before planning changes.\nTo run an example in a saved workspace, add --profile followed by your profile name. With --yes, use --profile, QUACKBACK_PROFILE or both QUACKBACK_URL and QUACKBACK_API_KEY.',
    }
  if (topic !== 'import') usage('Available guide: quackback guide import [source].')
  return sourceGuide(source, search)
}
