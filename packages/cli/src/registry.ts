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
function describe(spec: Spec, root: Command) {
  return {
    path: spec.path.split(' '),
    description: spec.description,
    effect: spec.effect,
    arguments: spec.args ?? '',
    ...(spec.argumentHint ? { argumentHint: spec.argumentHint } : {}),
    stdin: spec.path === 'auth login' ? 'token with --with-token' : (spec.stdin ?? 'none'),
    ...(spec.operation ? { operation: spec.operation } : {}),
    flags: (spec.options ?? []).map(([flag, description]) => ({ flag, description })),
    globalFlags: root.options.map((o) => ({ flag: o.flags, description: o.description })),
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
  return text.toLowerCase().match(/[\p{L}\p{N}_:-]+/gu) ?? []
}

function pluralOf(word: string) {
  if (/[^aeiou]y$/.test(word)) return word.slice(0, -1) + 'ies'
  return word + (/(?:s|x|ch|sh)$/.test(word) ? 'es' : 's')
}

// Keep flags and scopes intact. Also match their individual words, so "connect"
// isn't a hit for "disconnect" and "ai" doesn't appear in "email".
function searchScore(spec: Spec, words: string[], phrase: string, literal: string, show: boolean) {
  if (!words.length) return 0
  if (spec.path === literal) return Number.MAX_SAFE_INTEGER
  if (spec.path.replaceAll('-', ' ') === literal) return Number.MAX_SAFE_INTEGER - 1
  if (spec.path === phrase) return Number.MAX_SAFE_INTEGER - 2
  const path = spec.path.split(' ')
  const parts = path.flatMap((part) => part.split('-'))
  const keywords = wordsIn(spec.keywords ?? '')
  const text = [
    spec.path,
    spec.keywords,
    spec.description,
    spec.scope,
    spec.permission,
    ...(spec.fields ?? []),
    ...(spec.options?.map(([flag]) => flag + ' ' + flag.replace(/^--/, '')) ?? []),
  ].join(' ')
  const terms = wordsIn(text + ' ' + text.replace(/[-_:]/g, ' '))
  // "Show me my exports" should prefer the list over creating a new export.
  let score = show && path[1] === 'list' ? 4 : 0
  for (const word of words) {
    const plural = pluralOf(word)
    if (path.includes(word)) score += 9
    else if (path.includes(plural)) score += 8
    else if (
      parts.includes(word) ||
      (word === 'edit' && path[1] === 'update') ||
      (word === 'make' && path[1] === 'create')
    )
      score += 7
    else if (parts.includes(plural) || keywords.includes(word)) score += 6
    else if (terms.includes(word)) score += 2
    else if (word.length >= 3 && terms.some((t) => t.startsWith(word))) score += 1
    else return -1
  }
  return score
}

function rank(specs: Spec[], query: string) {
  const terms = wordsIn(query)
  if (terms[0] === 'quackback' && terms.length > 1) terms.shift()
  const literal = terms.join(' ')
  const task = terms.filter(
    (t) =>
      !/^(?:how|do|does|i|am|is|can|could|the|a|an|my|our|please|to|from|in|on|by|with|for|quackback|me|show)$/.test(
        t
      )
  )
  const words = task.length ? task : terms
  const phrase = words.join(' ')
  // "Show unread tickets" asks for a read. "tickets unread" marks a ticket unread.
  const show = terms[0] === 'show' && !terms.includes('how')
  const readOnly = (spec: Spec) => spec.effect === 'read' || spec.effect === 'offline'
  return specs
    .map((spec) => ({ spec, score: searchScore(spec, words, phrase, literal, show) }))
    .filter((x) => x.score >= 0)
    .sort((a, b) => {
      if (show || words[0] === 'list') {
        const preferRead = Number(readOnly(b.spec)) - Number(readOnly(a.spec))
        if (preferRead) return preferRead
      }
      return b.score - a.score
    })
}

export function discovery(specs: Spec[], root: Command): Spec {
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
      // Prefer "login" for "log in", but keep other phrases such as "sign in methods".
      const joined = query.replace(/\b(log|sign)\s+(in|out)\b/gi, '$1$2')
      const candidates = group.length ? group : specs
      let matches = rank(candidates, joined)
      if (!matches.length && joined !== query) matches = rank(candidates, query)
      const selected = wordsIn(query).length ? matches.slice(0, 5) : matches
      return {
        data: selected.map(({ spec }) => describe(spec, root)),
        meta: { matches: matches.length },
        get human() {
          if (!selected.length)
            return 'No matching commands. Try fewer keywords or run quackback commands to list them all.'
          const lines = selected.map(({ spec }) =>
            [
              labelled('', [spec.path, spec.effect, spec.scope].filter(Boolean).join(' · ')),
              labelled('', spec.description, 2),
            ].join('\n')
          )
          if (selected.length < matches.length)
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
    const [noun, verb] = spec.path.split(' ')
    let parent = root
    if (verb) {
      let group = groups.get(noun!)
      if (!group) {
        group = root.command(noun!).description(groupDescriptions[noun!] ?? 'Workspace operations')
        groups.set(noun!, group)
      }
      if (selectedGroup && selectedGroup !== noun) continue
      parent = group
    }
    const child = parent.command(verb ?? noun!).description(spec.description)
    if (spec.args && spec.argumentHint) child.argument(spec.args, spec.argumentHint)
    else if (spec.args) child.arguments(spec.args)
    for (const [flag, help] of spec.options ?? []) child.option(flag, help)
    child.addHelpText(
      'after',
      `\nExample:\n  ${spec.example}\nEffect: ${spec.effect}${spec.scope ? ' · ' + spec.scope : ''}${spec.permission ? ' · ' + spec.permission : ''}\n`
    )
    child.action(async () => {
      const opts = child.optsWithGlobals() as Options & { input?: boolean }
      opts.noInput = opts.input === false
      if (opts.json && opts.human) usage('Choose only one of --json and --human.')
      ready(await spec.run(child.args, opts))
    })
  }
}
const groupDescriptions: Record<string, string> = {
  docs: 'Review and synchronize draft articles from a managed source',
  import: 'Inspect files, plan a migration and reconcile the results',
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
  api: 'Query reviewed API routes',
  access: 'Check the current key’s effective permissions',
  roles: 'List and manage workspace roles and permissions',
  audit: 'Read workspace audit history',
  keys: 'Create, inspect, rotate and revoke scoped workspace API keys',
  invitations: 'Invite teammates and manage pending invitations',
  teams: 'Configure support teams and their memberships',
  billing: 'Review pricing and manage your workspace subscription',
  workspace: 'Set up and inspect a Quackback workspace',
  auth: 'Manage workspace credentials',
  settings: 'Review and apply workspace settings',
}
