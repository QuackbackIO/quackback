import { Command } from 'commander'
import { type Options, type Result, Problem, labelled, usage, usageHelp } from './result'

type Effect = 'offline' | 'local-write' | 'read' | 'stage' | 'write'
type OptionSpec = [flag: string, description: string]
export interface Spec {
  path: string
  args?: string
  /** Where to find a single required argument. Also shown when it is missing. */
  argumentHint?: string
  description: string
  keywords?: string
  effect: Effect
  scope?: string
  permission?: string
  fields?: string[]
  defaultFields?: string[]
  defaultFieldsWithLocale?: string[]
  stdin?: string
  operation?: string
  options?: OptionSpec[]
  example: string
  run: (args: string[], options: Options) => Promise<Result> | Result
}
export const filters: OptionSpec[] = [['--fields <names>', 'Comma-separated result fields']]
export const searchOption: OptionSpec = ['--search <text>', 'Find matching results']
export const sourceOption: OptionSpec = [
  '--from <format>',
  'Choose a source reader. For public website plans use website, docusaurus or mintlify',
]
export const pageOptions: OptionSpec[] = [
  [
    '--allow-excluded-pages',
    'Accept the listed files and folders outside the documentation selection',
  ],
  ['--skip-unsupported-pages', 'Leave out the listed pages with images, HTML or dynamic content'],
]
export const mapOption: OptionSpec = ['--map <file>', 'Read a reviewed JSON mapping']
export const outOption: OptionSpec = ['--out <file>', 'Save to a new private file']
export const diffOption: OptionSpec = ['--exit-code', 'Return exit code 10 for a non-empty plan']
export const yesOption: OptionSpec = [
  '--yes',
  'Confirm with --profile, QUACKBACK_PROFILE or both QUACKBACK_URL and QUACKBACK_API_KEY',
]
export const reportOption: OptionSpec = [
  '--report <file>',
  'Write a private JSON report without replacing an existing file',
]

const exits = {
  0: 'success',
  1: 'failed',
  2: 'invalid_usage',
  3: 'requires_action',
  4: 'invalid_credentials',
  10: 'changes',
  11: 'incomplete',
  12: 'outcome_unknown',
  13: 'pending',
}
const groupsByStability = {
  supported: `commands help auth doctor guide version workspace access profile api posts comments
    boards tags statuses changelog changelog-labels articles categories inbox inbox-views tickets
    ticket-types ticket-statuses conversations messages labels conversation-attributes files
    settings keys webhooks exports audit billing`,
  preview: `import post-views suggestions moderation roadmaps apps languages companies
    company-attributes users user-attributes user-tags segments members invitations
    portal-invitations teams macros assets notifications email analytics developers`,
  experimental: `sla workflows status incidents incident-templates status-subscribers monitors
    monitor-groups maintenance downtimes ai agent copilot skills guidance connectors documents
    snippets websites web-pages identity roles portal domains widget integrations integration-sync docs`,
}
type Stability = keyof typeof groupsByStability
const levels = new Map<string, Stability>()
for (const level of Object.keys(groupsByStability) as Stability[])
  for (const group of groupsByStability[level].split(/\s+/)) levels.set(group, level)

function stability(spec: Spec) {
  const group = spec.path.split(' ')[0]!
  const level = levels.get(group)
  if (!level) throw new Error('Missing stability for ' + group)
  return group === 'api' && spec.effect === 'write' ? 'experimental' : level
}

function summary(spec: Spec) {
  return {
    path: spec.path.split(' '),
    description: spec.description,
    effect: spec.effect,
    stability: stability(spec),
  }
}

function globalFlags(root: Command) {
  return root.options.map((o) => ({ flag: o.flags, description: o.description }))
}

function describe(spec: Spec, root: Command) {
  return {
    ...summary(spec),
    arguments: spec.args ?? '',
    ...(spec.argumentHint ? { argumentHint: spec.argumentHint } : {}),
    stdin: spec.path === 'auth login' ? 'token with --with-token' : (spec.stdin ?? 'none'),
    ...(spec.operation ? { operation: spec.operation } : {}),
    flags: (spec.options ?? []).map(([flag, description]) => ({ flag, description })),
    globalFlags: globalFlags(root),
    scope: spec.scope ?? null,
    permission: spec.permission ?? null,
    output: {
      schemaVersion: 1,
      fields: spec.fields ?? [],
      ...(spec.defaultFields ? { defaultFields: spec.defaultFields } : {}),
      ...(spec.defaultFieldsWithLocale
        ? { defaultFieldsWithLocale: spec.defaultFieldsWithLocale }
        : {}),
      untrustedContent: true,
    },
    example: spec.example,
    exitCodes: exits,
  }
}

function wordsIn(text: string): string[] {
  return text.toLowerCase().match(/[\p{L}\p{N}_:-]+(?:\.[\p{L}\p{N}_:-]+)*/gu) ?? []
}

function pluralOf(word: string) {
  if (/[^aeiou]y$/.test(word)) return word.slice(0, -1) + 'ies'
  return word + (/(?:s|x|ch|sh)$/.test(word) ? 'es' : 's')
}

const synonyms = new Map<string, string[]>([
  ['setup', ['connect', 'create', 'configure']],
  ['connect', ['authorize']],
  ['install', ['connect', 'authorize', 'installation']],
  ['remove', ['delete', 'revoke', 'disconnect']],
  ['delete', ['remove', 'revoke', 'disconnect']],
  ['ban', ['block']],
  ['close', ['resolve', 'end']],
  ['end', ['cancel', 'close']],
  ['disable', ['disconnect', 'off']],
  ['open', ['get', 'reopen']],
  ['unread', ['unreadcount']],
  ['find', ['list', 'search']],
  ['csv', ['spreadsheet', 'table']],
  ['edit', ['update']],
  ['make', ['create']],
  ['write', ['create']],
  ['respond', ['reply']],
  ['compare', ['diff']],
  ['people', ['users', 'members']],
])

const destructiveVerbs = new Set(
  wordsIn(`end close resolve undo dismiss replace keep reset delete remove revoke disconnect
    purge cancel clear rotate unpublish archive block disable discard reject merge unmerge
    unlink`)
)

// Keep flags, scopes and permissions intact. Also match flag and scope words,
// so "connect" isn't a hit for "disconnect", "ai" doesn't appear in "email",
// and a shared permission such as post.vote_on_behalf doesn't match "vote".
function searchEntry(spec: Spec) {
  const path = spec.path.split(' ')
  const parts = path.flatMap((part) => part.split('-'))
  const keywords = wordsIn(spec.keywords ?? '')
  const targets = new Set([...path, ...parts, ...keywords])
  const raw = /^api (get|post|put|patch|delete)$/.test(spec.path)
  const text = [
    spec.path,
    spec.keywords,
    spec.description,
    spec.scope,
    ...(spec.fields ?? []),
    ...(spec.options?.flatMap(([flag]) => {
      const name = flag.split(' ')[0]!
      return [name, name.replace(/^--/, '')]
    }) ?? []),
  ].join(' ')
  const terms = new Set([
    ...wordsIn(text + ' ' + text.replace(/[-_:]/g, ' ')),
    ...(spec.permission ? wordsIn(spec.permission) : []),
  ])
  const read = spec.effect === 'read' || spec.effect === 'offline'
  const destructive = !read && path[1]?.split('-').find((verb) => destructiveVerbs.has(verb))
  return { spec, path, parts, keywords, targets, terms, read, destructive, raw }
}
type Entry = ReturnType<typeof searchEntry>

function searchScore({ path, parts, terms, keywords, targets, destructive }: Entry, word: string) {
  const plural = pluralOf(word)
  if (path.includes(word) || destructive === word) return 9
  if (path.includes(plural)) return 8
  if (parts.includes(word)) return 7
  // Without a second target, "remove user" still means deleting the user.
  if (word === 'remove' && keywords.includes(word)) return 4
  if (parts.includes(plural) || keywords.includes(word)) return 6
  for (const synonym of synonyms.get(word) ?? []) {
    if (targets.has(synonym)) return 5
    if (terms.has(synonym)) return 2
  }
  if (terms.has(word)) return 2
  if (word.length >= 3) for (const term of terms) if (term.startsWith(word)) return 1
  return 0
}

// Break ties for unknown words by the number of adjacent letter pairs in common.
function similarity(word: string, part: string) {
  let pairs = 0
  for (let i = 1; i < part.length; i++) if (word.includes(part.slice(i - 1, i + 1))) pairs++
  return pairs / (word.length + part.length)
}

function rank(entries: Entry[], query: string) {
  const terms = wordsIn(query)
  if (terms[0] === 'quackback' && terms.length > 1) terms.shift()
  const literal = terms.join(' ')
  const task = wordsIn(
    literal
      .replace(/\bset up\b/g, 'setup')
      .replace(/\bturn off\b/g, 'disable')
      .replace(/\b(log|sign) out\b/g, '$1out')
      .replace(/\bsign in\b(?! (methods|domains))/, 'signin')
      .replace(/(?<!\bemail )\blog in\b/, 'login')
      .replace(/ list of\b/, '')
  ).filter(
    (t) =>
      !/^(?:how|do|does|i|am|is|can|could|the|a|an|my|our|please|to|from|in|on|by|with|for|quackback|me|show)$/.test(
        t
      )
  )
  const words = task.length ? task : terms
  const phrase = words.join(' ')
  const show = (terms[0] === 'show' && !terms.includes('how')) || words[0] === 'unread'
  const targets = words.filter(
    (word) => !destructiveVerbs.has(word) && !/^(or|and|it|all|everything|right|now)$/.test(word)
  )
  const verb = words.find((word) => destructiveVerbs.has(word))
  const actions = (verb ? [verb] : words).flatMap((word) => [word, ...(synonyms.get(word) ?? [])])
  if (verb === 'undo') actions.push(...words.map((word) => 'un' + word))
  const matches = entries.map((entry) => {
    const { spec, path, destructive } = entry
    const exact = spec.path === literal || spec.path.replaceAll('-', ' ') === literal
    // Require an explicit verb and its target before suggesting a destructive change.
    const allowed =
      exact ||
      entry.read ||
      (!destructive && !verb) ||
      (!show &&
        (destructive ? actions.includes(destructive) : verb && entry.terms.has(verb)) &&
        targets.some((word) => entry.targets.has(word) || entry.targets.has(pluralOf(word))))
    const list = words[0] === 'open' && words.includes(path[0]!)
    const score = path[1] === 'list' ? (list ? 16 : show ? 6 : 0) : 0
    return { spec, entry, allowed, exact, score, hits: 0 }
  })
  for (const word of words) {
    const scores = matches.map(({ entry }) => searchScore(entry, word))
    const frequency = scores.filter(Boolean).length
    // Inverse document frequency gives rare terms more weight than common verbs.
    const weight = 1 + Math.log((entries.length + 1) / (frequency + 1)) / 6
    for (const [i, match] of matches.entries()) {
      const points = scores[i]!
      if (points) match.hits++
      match.score += (points || -2) * weight
    }
  }
  // An explicit action and target suffice even with extra words in the question.
  const closest = !matches.some(
    (m) => m.allowed && (m.exact || m.entry.destructive || m.hits > words.length / 2)
  )
  if (closest) {
    for (const m of matches)
      for (const word of words)
        m.score += Math.max(...m.entry.path.map((part) => similarity(word, part)))
  }
  // "Show unread tickets" asks for a read. "tickets unread" marks a ticket unread.
  const preferRead = show || words[0] === 'list'
  const ranked = matches.filter((m) => (closest ? m.entry.read : m.allowed && (m.exact || m.hits)))
  const best = Math.max(...ranked.map((m) => m.hits))
  const preferred = (m: (typeof ranked)[number]) => m.entry.read && m.hits >= best - 1
  ranked.sort((a, b) => {
    if (a.exact !== b.exact) return a.exact ? -1 : 1
    if (a.entry.raw !== b.entry.raw) return a.entry.raw ? 1 : -1
    if (preferRead && preferred(a) !== preferred(b)) return preferred(a) ? -1 : 1
    return Number(b.spec.path === phrase) - Number(a.spec.path === phrase) || b.score - a.score
  })
  return { matches: ranked, closest }
}

export function discovery(specs: Spec[], root: Command): Spec {
  let entries: Entry[] | undefined
  return {
    path: 'commands',
    args: '[path...]',
    description: 'List a group, search by task or inspect a command schema offline',
    keywords: 'help discover scopes fields syntax',
    effect: 'offline',
    options: [searchOption],
    example: 'quackback commands --search "top feature requests" --json',
    run(args, opts) {
      if (args.length && opts.search !== undefined) usage('Select a command path or use --search.')
      const group = args.length === 1 ? specs.filter((c) => c.path.startsWith(args[0] + ' ')) : []
      if (args.length && !group.length) {
        const spec = specs.find((c) => c.path === args.join(' '))
        if (!spec) {
          const group = specs.find((c) => c.path.startsWith(args[0] + ' '))?.path.split(' ')[0]
          throw new Problem('invalid_usage', 'Unknown command path.', 2, usageHelp(group ?? ''))
        }
        const data = describe(spec, root)
        const flagWidth = Math.max(12, ...data.flags.map(({ flag }) => flag.length + 2))
        const human = [
          ('quackback ' + spec.path + ' ' + data.arguments).trim(),
          labelled('', spec.description),
          ...(spec.argumentHint ? [labelled('', spec.argumentHint)] : []),
          '',
          '  ' + spec.example,
          '',
          'Effect      ' + spec.effect,
          'Stability   ' + data.stability,
          ...(spec.scope ? ['Scope       ' + spec.scope] : []),
          ...(spec.permission ? ['Permission  ' + spec.permission] : []),
          ...(data.output.fields.length
            ? [labelled('Fields', data.output.fields.join(', '), 12)]
            : []),
          ...data.flags.map(({ flag, description }) => labelled(flag, description, flagWidth)),
          '',
          'Run quackback ' + spec.path + ' --help for all options.',
        ].join('\n')
        return { data, human }
      }
      const query = opts.search ?? ''
      const search = wordsIn(query).length > 0
      const index = !search && !group.length
      const { matches, closest } = search
        ? rank((entries ??= specs.map(searchEntry)), query)
        : { matches: (group.length ? group : specs).map((spec) => ({ spec })), closest: false }
      const selected = search ? matches.slice(0, closest ? 3 : 5) : matches
      return {
        data: selected.map(({ spec }) => (index ? summary(spec) : describe(spec, root))),
        meta: {
          matches: closest ? 0 : matches.length,
          ...(closest ? { closest: true } : {}),
          ...(index ? { globalFlags: globalFlags(root), exitCodes: exits } : {}),
        },
        get human() {
          const lines = selected.map(({ spec }) =>
            [
              labelled(
                '',
                [spec.path, spec.effect, spec.scope, stability(spec)].filter(Boolean).join(' · ')
              ),
              labelled('', spec.description, 2),
            ].join('\n')
          )
          if (closest) lines.unshift('No good match. These are the three closest commands.')
          else if (selected.length < matches.length)
            lines.push(
              labelled(
                '',
                `Showing ${selected.length} of ${matches.length} matches. Add a keyword to narrow the search.`
              )
            )
          return lines.join('\n\n')
        },
      }
    },
  }
}

export function install(
  root: Command,
  specs: Spec[],
  ready: (r: Result) => void,
  selectedGroup?: string
) {
  const groups = new Map<string, Command>()
  for (const spec of specs) {
    const level = stability(spec)
    const [noun, verb] = spec.path.split(' ')
    let parent = root
    if (verb) {
      let group = groups.get(noun!)
      if (!group) {
        const description = groupDescriptions[noun!] ?? 'Workspace operations'
        group = root.command(noun!).description('[' + levels.get(noun!) + '] ' + description)
        groups.set(noun!, group)
      }
      if (selectedGroup && selectedGroup !== noun) continue
      parent = group
    }
    const child = parent
      .command(verb ?? noun!)
      .description(spec.description)
      .summary('[' + level + '] ' + spec.description)
    if (spec.args && spec.argumentHint) child.argument(spec.args, spec.argumentHint)
    else if (spec.args) child.arguments(spec.args)
    for (const [flag, help] of spec.options ?? []) child.option(flag, help)
    child.addHelpText(
      'after',
      `\nExample:\n  ${spec.example}\nStability: ${level}\nEffect: ${spec.effect}${spec.scope ? ' · ' + spec.scope : ''}${spec.permission ? ' · ' + spec.permission : ''}\n`
    )
    child.action(async () => {
      const opts = child.optsWithGlobals() as Options & { input?: boolean }
      opts.noInput = opts.input === false
      if (opts.json && opts.human) usage('Choose only one of --json and --human.')
      opts.experimental = level === 'experimental' && spec.effect === 'write'
      ready(await spec.run(child.args, opts))
    })
  }
}
const groupDescriptions: Record<string, string> = {
  docs: 'Review and synchronize draft articles from a managed source',
  import: 'Inspect and transfer files. Website imports and draft sync are experimental',
  statuses: 'Configure feedback statuses',
  labels: 'Manage conversation labels, including usage, archival and restoration',
  'ticket-types': 'Design ticket types and customer intake forms',
  'ticket-statuses': 'Configure ticket statuses and customer-facing stages',
  macros: 'Create and apply saved replies with optional conversation actions',
  sla: 'Set service levels and review workflow usage',
  workflows: 'Build, preview, version and run support workflows',
  'company-attributes': 'Manage the fields available on company profiles',
  'user-attributes': 'Manage the fields available on people profiles',
  'user-tags': 'Find and reuse tags for people',
  analytics: 'Review feedback, visitor, support and Quackback AI reports',
  'changelog-labels': 'Manage release labels and audience gates',
  exports: 'Export a private workspace archive and track its progress',
  domains: 'Manage workspace domains and trusted portal hostnames',
  identity: 'Manage sign-in methods, identity providers, claims and domain enforcement',
  developers: 'Manage MCP and OAuth registration',
  profile: 'Manage your name and language',
  notifications: 'Review your alerts and notification preferences',
  inbox: 'List and count your unified support inbox',
  'inbox-views': 'Save support queues and manage pins',
  'post-views': 'Save feedback inbox filters',
  'conversation-attributes': 'Manage custom conversation and ticket fields',
  'status-subscribers': 'Manage status subscribers, requests and opt-outs',
  'monitor-groups': 'Group services and set their incident policy',
  'incident-templates': 'Prepare reusable status updates',
  guidance: 'Manage when AI instructions apply and review their usage',
  skills: 'Manage AI skills and the assistants using them',
  ai: 'Inspect AI tools and manage how AI Agent and Copilot work',
  websites: 'Manage recurring website knowledge sources for AI',
  'web-pages': 'Inspect and control individual AI knowledge pages',
  agent: 'Configure the customer-facing AI Agent and its messenger deployment',
  copilot: 'Configure Copilot knowledge, tools and Q&A',
  connectors: 'Connect AI assistants to MCP tools and manage consent',
  'integration-sync': 'Review, verify and recover individual integration operations',
  integrations: 'Discover, authorize and configure workspace integrations',
  languages: 'Review translation coverage and draft localized messages',
  portal: 'Review and publish portal access and appearance',
  'portal-invitations': 'Invite customers to a private portal',
  assets: 'Upload public images, stage branding and check storage limits',
  messages: 'Read, edit and save support messages',
  tags: 'Manage feedback tags',
  members: 'Look up teammates and manage roles',
  boards: 'Manage feedback boards',
  posts: 'Collect, triage, vote on and merge feedback',
  comments: 'Discuss posts and add internal notes',
  moderation: 'Review pending feedback and comments',
  suggestions: 'Review suggested duplicate posts',
  tickets: 'Assign, reply to and resolve support tickets',
  conversations: 'Manage the support inbox and internal notes',
  companies: 'Find companies and accounts',
  users: 'Find or update customers and their attributes',
  segments: 'Manage membership of customer segments',
  articles: 'Write, publish and translate help articles',
  categories: 'Organize and translate help categories',
  changelog: 'Draft, translate and publish release announcements',
  widget: 'Check messenger installation and SDK version',
  roadmaps: 'Configure roadmaps and their columns',
  status: 'Check the current service status',
  monitors: 'Manage uptime checks and alert endpoints',
  maintenance: 'Schedule maintenance windows',
  incidents: 'Publish incident updates and resolutions',
  downtimes: 'Review and act on monitor downtime',
  email: 'Review email settings and manage the footer',
  documents: 'Maintain AI knowledge documents',
  snippets: 'Manage reusable AI answers',
  files: 'Upload attachments for posts, comments and support',
  webhooks: 'Manage event deliveries and signing credentials',
  apps: 'Link external records to feedback',
  api: 'Query reviewed API routes. Direct writes are experimental',
  access: 'Check the current key’s effective permissions',
  roles: 'List and manage workspace roles and permissions',
  audit: 'Read workspace audit history',
  keys: 'Create, inspect, rotate and revoke scoped workspace API keys',
  invitations: 'Invite teammates and manage pending invitations',
  teams: 'Configure support teams and their memberships',
  billing: 'Check pricing, usage and invoices or open Plan & billing',
  workspace: 'Set up and inspect a Quackback workspace',
  auth: 'Manage workspace credentials',
  settings: 'Review and apply workspace settings',
}
