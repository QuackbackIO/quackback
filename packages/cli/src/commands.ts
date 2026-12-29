import { setupCommand } from './api/setup'
import { accessibleCommands, explainAccess } from './api/access'
import { operationCommands } from './api/operations'
import { exportCommands } from './api/exports'
import { billingCommands } from './api/billing'
import { publishCommand } from './api/publish'
import { transferCommands } from './import/transfer'
import { settingsCommands } from './api/settings'
import { authCommands } from './api/identity'
import { readCommands } from './api/read'
import type { Command } from 'commander'
import { guide, sourceGuide } from './import/catalog'
import { inspectCommand } from './import/inspect'
import {
  type Spec,
  discovery,
  searchOption,
  sourceOption,
  mapOption,
  pageOptions,
  reportOption,
} from './registry'

export function commands(root: Command): Spec[] {
  const specs: Spec[] = [
    ...authCommands(),
    setupCommand,
    ...readCommands(),
    publishCommand,
    ...settingsCommands(),
    ...billingCommands(),
    ...exportCommands(),
    ...operationCommands(),
    {
      path: 'guide',
      args: '[topic] [source]',
      effect: 'offline',
      description: 'Read a migration recipe, including export requirements and gaps',
      keywords: 'migrate switch provider instructions help import docs',
      options: [searchOption],
      example: 'quackback guide import mintlify',
      run: ([topic, source], opts) => guide(topic, source, opts.search),
    },
    {
      path: 'import sources',
      description: 'List local readers and provider guides',
      keywords: 'format supported migrations list providers',
      effect: 'offline',
      options: [searchOption],
      example: 'quackback import sources --search feedback',
      run: (_, opts) => sourceGuide(undefined, opts.search),
    },
    {
      path: 'import inspect',
      args: '<source>',
      description: 'Check an export or docs folder locally without uploading anything',
      keywords:
        'move docs documentation feedback posts articles migrate canny csv markdown docusaurus mintlify zip check files validate data offline',
      effect: 'offline',
      options: [
        sourceOption,
        mapOption,
        ...pageOptions,
        ['--write-map <file>', 'Create a suggested mapping without overwriting a file'],
        ['--include-labels', 'Add source status and board labels to the private feedback map'],
        reportOption,
        [
          '--posts-only',
          'Check whether the mapped posts can be staged separately from related tables',
        ],
        ['--verbose', 'Show up to 100 example issues'],
        ['--destinations', 'Show optional sign-in commands without connecting or uploading'],
      ],
      fields: [
        'source',
        'inventory',
        'readiness',
        'omissions',
        'sourceDrafts',
        'coverage',
        'mappings',
        'issueCounts',
        'issues',
        'issuesTruncated',
      ],
      example: 'quackback import inspect ./export --write-map mapping.json',
      run: ([source], opts) => inspectCommand(source!, opts),
    },
    ...transferCommands(),
  ]
  specs.push(explainAccess(specs), accessibleCommands(specs))
  specs.unshift(discovery(specs, root))
  return specs
}
