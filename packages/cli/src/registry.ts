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
export const mapOption: OptionSpec = ['--map <file>', 'Read a reviewed JSON mapping']
export const outOption: OptionSpec = ['--out <file>', 'Save to a new private file']
export const diffOption: OptionSpec = ['--exit-code', 'Return exit code 10 for a non-empty plan']
export const yesOption: OptionSpec = ['--yes', 'Confirm this exact change in a trusted job']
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
      const terms = (opts.search ?? '').toLowerCase().match(/[\p{L}\p{N}_:-]+/gu) ?? []
      const taskWords = terms.filter(
        (t) =>
          !/^(?:how|do|does|i|can|could|the|a|an|my|our|please|to|from|in|on|with|for|quackback)$/.test(
            t
          )
      )
      const words = taskWords.length ? taskWords : terms
      const matches = (group.length ? group : specs)
        .map((spec) => {
          const text = [
            spec.path,
            spec.keywords,
            spec.description,
            spec.scope,
            spec.permission,
            ...(spec.options?.map(([flag]) => flag) ?? []),
          ]
            .join(' ')
            .toLowerCase()
          const score = words.every((w) => text.includes(w))
            ? words.reduce(
                (n, w) => n + (spec.path.includes(w) ? 5 : spec.keywords?.includes(w) ? 3 : 1),
                0
              )
            : -1
          return { spec, score }
        })
        .filter((x) => x.score >= 0)
        .sort((a, b) => b.score - a.score)
      const selected = words.length ? matches.slice(0, 5) : matches
      return {
        data: selected.map(({ spec }) => describe(spec, root)),
        meta: { matches: matches.length },
        get human() {
          if (!selected.length)
            return 'No matching commands. Try fewer keywords or run quackback commands to list them all.'
          return selected
            .map(({ spec }) =>
              [
                labelled('', [spec.path, spec.effect, spec.scope].filter(Boolean).join(' · ')),
                labelled('', spec.description, 2),
              ].join('\n')
            )
            .join('\n\n')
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
