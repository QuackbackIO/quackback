import { Command } from 'commander'
import { type Options, type Result, labelled, usage } from './result'

type Effect = 'offline' | 'local-write' | 'read' | 'stage' | 'write'
type OptionSpec = [flag: string, description: string]
export interface Spec {
  path: string
  args?: string
  description: string
  keywords?: string
  effect: Effect
  scope?: string
  permission?: string
  fields?: string[]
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
    stdin: spec.path === 'auth login' ? 'token with --with-token' : (spec.stdin ?? 'none'),
    ...(spec.operation ? { operation: spec.operation } : {}),
    flags: (spec.options ?? []).map(([flag, description]) => ({ flag, description })),
    globalFlags: root.options.map((o) => ({ flag: o.flags, description: o.description })),
    scope: spec.scope ?? null,
    permission: spec.permission ?? null,
    output: { schemaVersion: 1, fields: spec.fields ?? [], untrustedContent: true },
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
        if (!spec) usage('Unknown command path. Try quackback commands.')
        const data = describe(spec, root)
        const flagWidth = Math.max(12, ...data.flags.map(({ flag }) => flag.length + 2))
        const human = [
          ('quackback ' + spec.path + ' ' + data.arguments).trim(),
          labelled('', spec.description),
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
    if (spec.args) child.arguments(spec.args)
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
  import: 'Inspect exports and documentation on this computer',
}
