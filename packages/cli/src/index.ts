import { Command, CommanderError, Help, type HelpConfiguration } from 'commander'
import pkg from '../package.json'
import {
  InvalidRange,
  Problem,
  display,
  failure,
  type Result,
  usageHelp,
  usageMessage,
  localProfile,
} from './result'
import { install } from './registry'
import { commands } from './commands'
import { fileWarning } from './api/profiles'

// Commander quotes user input in diagnostics. Only repeat a suggestion
// when it matches a name or long flag found in our own registry.
function correction(command: Command, error: CommanderError) {
  if (!['commander.unknownCommand', 'commander.unknownOption'].includes(error.code)) return ''
  const name = /\n\(Did you mean ([a-z-]+)\?\)$/.exec(error.message)?.[1]
  if (!name) return ''
  if (error.code === 'commander.unknownCommand')
    return command.commands.some((child) => child.name() === name) ? name : ''
  for (let cmd: Command | null = command; cmd; cmd = cmd.parent) {
    if (
      cmd
        .createHelp()
        .visibleOptions(cmd)
        .some((option) => option.long === name)
    )
      return name
  }
  return ''
}

function commandPath(command: Command): string {
  return command.parent ? (commandPath(command.parent) + ' ' + command.name()).trim() : ''
}

// Only inspect descriptions from the command registry. Never format a
// suggestion from Commander’s copy of the argument supplied by the user.
function inputAdvice(command: Command, description: string) {
  const { flag, note } = localProfile(command.optsWithGlobals())
  if (!flag) return description
  const example = description.match(/\bquackback (?:[a-z-]+ list|billing plans)\b/)?.[0]
  if (!example) return description
  // A full stop next to the closing quote becomes part of a pasted name.
  return (
    description
      .replace(example + '.', example + ' for this workspace.')
      .replace(example, example + flag) + note
  )
}

function installUsageErrors(command: Command) {
  command.exitOverride((error) => {
    if (error.exitCode === 0) throw error
    const name = commandPath(command)
    const path = ('quackback ' + name).trim()
    let message = 'Invalid arguments for ' + path + '.'
    let syntax = ''
    if (error.code === 'commander.optionMissingArgument') {
      const option = command.options.find((o) => error.message.includes("'" + o.flags + "'"))
      if (option) {
        message = 'Missing value for ' + option.flags + '.'
        const detail = inputAdvice(command, option.description.trim())
        if (detail) message += ' ' + detail + (/[.?!]$/.test(detail) ? '' : '.')
      }
    } else if (error.code === 'commander.missingArgument') {
      const arg = command.registeredArguments.find((a) =>
        error.message.includes("'" + a.name() + "'")
      )
      if (arg) {
        message = 'Missing <' + arg.name() + '> for ' + path + '.'
        if (arg.description) syntax = inputAdvice(command, arg.description) + ' '
      }
    } else if (error.code === 'commander.excessArguments') {
      message = command.registeredArguments.length
        ? 'Too many arguments for ' + path + '.'
        : path + ' takes no arguments. Remove the extra argument.'
    } else if (error.code === 'commander.unknownOption') {
      message = 'Unknown option for ' + path + '.'
    } else if (error.code === 'commander.unknownCommand') {
      message = 'Unknown command for ' + path + '.'
    } else if (error.code === 'commander.help') {
      message = 'Choose a subcommand of ' + path + '.'
    }
    const children = command.commands.map((c) => c.name())
    const choices =
      children.length && children.length <= 8 ? ' Choose from ' + children.join(', ') + '.' : ''
    const match = correction(command, error)
    const target =
      error.code === 'commander.unknownCommand' && match ? (name + ' ' + match).trim() : name
    const { hint, helpArgs } = usageHelp(target)
    if (name === 'import inspect' && error.code === 'commander.missingArgument') {
      syntax = 'Give a file or folder path. For example, run quackback import inspect ./export. '
    } else if (name === 'import inspect' && error.code === 'commander.unknownOption') {
      // Match known mistakes only. The rest of the option may contain private input.
      if (/^error: unknown option '--recursive['=]/.test(error.message))
        syntax = 'Remove --recursive. The CLI already checks subfolders. '
      else if (/^error: unknown option '--path['=]/.test(error.message))
        syntax = 'Remove --path. Put your file or folder path after quackback import inspect. '
    } else if (error.code === 'commander.excessArguments' && command.registeredArguments.length) {
      syntax = 'This command takes ' + command.usage().replace(/^\[options\] /, '') + '. '
    }
    throw new Problem('invalid_usage', message, 2, {
      helpArgs,
      ...(match ? { suggestion: match } : {}),
      hint: match ? `Did you mean ${match}? ${hint}` : syntax + hint + choices,
    })
  })
  for (const child of command.commands) installUsageErrors(child)
}

const overview = [
  'Manage feedback, support, docs, settings, billing and migrations in a Quackback workspace.',
  '',
  'Start offline',
  '  quackback commands --search "top feature requests"',
  '  quackback guide import',
  '  quackback import inspect ./export --human',
  '',
  "Save a profile in your system's credential store. On macOS and Linux, --store file uses a private file instead.",
  '  quackback auth login',
  '  quackback auth login --url "$WORKSPACE_URL"',
  '  quackback auth login --store file',
  fileWarning,
  'On any system, you can set QUACKBACK_URL and QUACKBACK_API_KEY together instead.',
  '',
  'Check your workspace, top requests and inbox',
  '  quackback auth status',
  '  quackback posts list --sort votes --limit 5',
  '  quackback inbox list --limit 5',
].join('\n')

// Change only the root help. Command paths and the machine-readable catalog keep
// their original order. New groups stay visible until they get a heading.
function groupHelp(root: Command) {
  const headings: Record<string, string> = {
    'Find commands and connect': 'commands help auth doctor workspace access profile',
    'Feedback and roadmaps':
      'posts post-views boards statuses tags suggestions moderation comments roadmaps apps',
    Support:
      'tickets ticket-types ticket-statuses messages conversations conversation-attributes labels inbox inbox-views files macros teams sla workflows',
    'Docs and releases': 'articles categories changelog changelog-labels languages',
    'People and companies': 'companies company-attributes users user-attributes user-tags segments',
    'Service status':
      'status incidents incident-templates status-subscribers monitors monitor-groups maintenance downtimes',
    'Quackback AI':
      'ai agent copilot skills guidance connectors documents snippets websites web-pages',
    'Workspace administration':
      'settings members billing invitations identity roles portal portal-invitations domains widget assets notifications email analytics audit',
    'Developers and integrations': 'api developers integrations integration-sync keys webhooks',
    'Imports, exports and sync': 'guide import exports docs',
  }
  const lookup = new Map<string, string>()
  for (const [heading, names] of Object.entries(headings))
    for (const name of names.split(' ')) lookup.set(name, heading)
  for (const child of root.commands) child.helpGroup(lookup.get(child.name()) ?? 'Other commands')
}

// Keep JSON help independent of the caller's terminal. In narrow terminals
// Commander normally stops wrapping when the second column would be too small.
// Stack descriptions instead and let the terminal soft-wrap copyable examples.
function helpLayout(json: boolean): HelpConfiguration {
  if (json) return { helpWidth: 80 }
  const columns = process.stdout.columns
  if (!process.stdout.isTTY || !columns) return {}
  return {
    minWidthToWrap: 12,
    boxWrap(text, width) {
      const wrap = (line: string) => Help.prototype.boxWrap.call(this, line, width)
      if (text !== overview) return wrap(text)
      return text
        .split('\n')
        .map((line) => (line.startsWith('  quackback ') ? line : wrap(line)))
        .join('\n')
    },
    formatItem(term, termWidth, description, helper) {
      if (!description || columns - termWidth - 4 >= 40)
        return Help.prototype.formatItem.call(helper, term, termWidth, description, helper)
      const text = helper.boxWrap(description, Math.max(12, columns - 4))
      return '  ' + term + '\n    ' + text.replaceAll('\n', '\n    ')
    },
  }
}

// Usage and effect metadata sit outside Commander's option columns. Never
// insert hard line breaks in an example someone may paste into a shell.
function wrapHelpHeadings(text: string) {
  const width = process.stdout.columns
  if (!process.stdout.isTTY || !width) return text
  const helper = new Help()
  helper.minWidthToWrap = 12
  return text.replace(/^(Usage: |Effect: )(.+)$/gm, (_, heading: string, body: string) => {
    const wrapped = helper.boxWrap(body, width - heading.length)
    return heading + wrapped.replaceAll('\n', '\n' + ' '.repeat(heading.length))
  })
}

async function main(argv: string[]): Promise<number> {
  const json = argv.includes('--json') || (!process.stdout.isTTY && !argv.includes('--human'))
  let result: Result | undefined
  let help = ''
  const root = new Command('quackback')
    .description(overview)
    .version(pkg.version, '-V, --version')
    .option('--json', 'Write one JSON result, including failures (default when piped)')
    .option('--human', 'Write readable text even when piped')
    .option('--no-input', 'Do not prompt for input')
    .option(
      '--profile <name>',
      'Choose a saved profile. Include this option when you copy a workspace example.'
    )
    .configureHelp({ showGlobalOptions: true, ...helpLayout(argv.includes('--json')) })
    .exitOverride()
    .configureOutput({
      writeOut: (s) => {
        help += s
      },
      writeErr: () => {},
    })
  // Avoid creating hundreds of unused parsers on every invocation. Keep all
  // group names for help and suggestions. Fall back to the full tree whenever
  // the position of the subcommand is ambiguous.
  const group = argv.find((arg) => !['--json', '--human', '--no-input'].includes(arg))
  const specs = commands(root)
  install(
    root,
    specs,
    (value) => {
      result = value
    },
    group && !group.startsWith('-') && group !== 'help' ? group : undefined
  )
  // Commander's built-in help stops at the first path component.
  root
    .command('help [path...]')
    .description('Show help for a group or command')
    .action((parts: string[]) => {
      let command = root
      for (const name of parts) {
        const next = command.commands.find((child) => child.name() === name)
        if (!next)
          throw new Problem(
            'invalid_usage',
            'Unknown command path.',
            2,
            usageHelp(commandPath(command))
          )
        command = next
      }
      command.help()
    })
  groupHelp(root)
  installUsageErrors(root)
  let active: Command | undefined
  root.hook('preAction', (_, command) => {
    active = command
  })
  try {
    await root.parseAsync(argv.length ? argv : ['--help'], { from: 'user' })
    if (!result) throw new Problem('invalid_usage', 'Choose a subcommand. Use quackback --help.', 2)
    return display(result, json)
  } catch (e) {
    if (e instanceof CommanderError && e.exitCode === 0) {
      if (argv.includes('--json'))
        return display(
          {
            data:
              e.code === 'commander.version' ? { version: pkg.version } : { help: help.trimEnd() },
          },
          true
        )
      process.stdout.write(wrapHelpHeadings(help))
      return 0
    }
    // The parser can quote argv, including a token accidentally supplied as an option.
    const error =
      e instanceof CommanderError
        ? new Problem(
            'invalid_usage',
            'Invalid command, argument or option. Use quackback --help or <command> --help.',
            2
          )
        : failure(e)
    const detail = error.toJSON()
    detail.message = usageMessage(error, root.opts())
    if (detail.code === 'missing_scope' && !detail.requiredScope && active) {
      // A command can make several requests. The local scope is a useful
      // reference, but only the server can name the missing grant.
      const path = commandPath(active)
      const scope = specs.find((spec) => spec.path === path)?.scope
      if (scope) {
        detail.hint = `This version of quackback ${path} requires ${scope}. ` + (detail.hint ?? '')
        detail.helpArgs = usageHelp(path).helpArgs
      }
    }
    if (detail.code === 'invalid_usage' && !detail.helpArgs) {
      const help = usageHelp(active ? commandPath(active) : '')
      detail.helpArgs = help.helpArgs
      // A numeric range gives the whole fix. Keep the schema lookup for scripts.
      if (json || !(error instanceof InvalidRange)) detail.hint ??= help.hint
    }
    // --help --json wraps help text. Only commands returns the command schema.
    if (json && detail.hint && detail.helpArgs?.[0] === 'commands') {
      detail.hint += ' For the command schema, run quackback ' + detail.helpArgs.join(' ') + '.'
    }
    return display({ data: null, exit: error.exit, error: detail, meta: { complete: false } }, json)
  }
}

process.stdout.on('error', (err) => {
  // A reader such as head can close before the final write. Let main set
  // the status even if the consumer never reads the error or partial result.
  if ((err as NodeJS.ErrnoException).code === 'EPIPE') return
  throw err
})
process.exitCode = await main(process.argv.slice(2))
