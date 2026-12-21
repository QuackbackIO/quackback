// Negative controls for a complete local evidence bundle. No network or
// workspace access. Each check changes one thing in a fresh temporary copy.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const [source, tarball] = process.argv.slice(2)
if (!source || !tarball || source === '--help') {
  console.log('Usage: node check-verifier.mjs <evidence.json> <cli.tgz>')
  process.exit(source === '--help' ? 0 : 2)
}
const verifier = fileURLToPath(new URL('./verify-reports.mjs', import.meta.url))
const bundle = JSON.parse(readFileSync(source, 'utf8'))
const temporary = mkdtempSync(join(tmpdir(), 'quackback-verifier-'))
const path = join(temporary, 'copy.json')
let rejected = 0

function check(name, change, error) {
  const copy = structuredClone(bundle)
  change(copy)
  writeFileSync(path, JSON.stringify(copy), { mode: 0o600 })
  const result = spawnSync(process.execPath, [verifier, '--complete', '--bundle', path, tarball], {
    encoding: 'utf8',
    timeout: 60000,
  })
  if (result.error) throw result.error
  assert.equal(result.status, error ? 1 : 0, name)
  if (error) {
    assert.match(result.stderr, error, name)
    rejected++
  }
}
const suite = (b, name, platform = 'linux', arch = 'x64') =>
  b.runs.find(
    (s) =>
      s.client.platform === platform &&
      s.client.arch === arch &&
      s.scenarios.some((t) => t.name === name)
  )
const row = (b, name) => suite(b, name).scenarios.find((s) => s.name === name)
// The standard and import suites both have a case called archives.
const input = (b, name) =>
  (name === 'archives'
    ? suite(b, 'sourcecsv').scenarios.find((s) => s.name === name)
    : row(b, name)
  ).source
const scale = (b) => row(b, 'scale').measurements
const firstKey = (o) => Object.keys(o)[0]
try {
  check('Unchanged evidence', () => {})
  check(
    'Guide presented as importer',
    (b) => {
      b.catalog.find((s) => s.id === 'linear').support = 'inspect'
    },
    /Source support differs for linear/
  )
  check(
    'Incorrect website support',
    (b) => {
      b.catalog.find((s) => s.id === 'gitbook').website = true
    },
    /Wrong site adapter for gitbook/
  )
  check(
    'Altered inspection status',
    (b) => {
      b.samples['canny-ideas'].json.meta.planning.status = 'ready'
    },
    /Inconsistent inspection example canny-ideas/
  )
  check(
    'Swapped inspection fixture',
    (b) => {
      b.samples.featurebase.json.data.source.sha256 = b.proof.fixtureDigests.csv
    },
    /Wrong example input for featurebase/
  )
  check(
    'Site page count inflated',
    (b) => b.builders.docusaurus[0].pages++,
    /Compiled inputs differ from the builds/
  )
  check(
    'Changed compiled input',
    (b) => {
      input(b, 'compiledfirst').project = 'docusaurus-210'
    },
    /Compiled inputs differ from the builds/
  )
  check(
    'Mintlify broken link',
    (b) => b.builders.mintlify[0].brokenLinks++,
    /Inconsistent Mintlify validation/
  )
  check(
    'Partial run',
    (b) => {
      b.runs[0].partial = true
    },
    /Incomplete test report/
  )
  check(
    'Wrong package',
    (b) => {
      b.runs[0].sha256 = '0'.repeat(64)
    },
    /digest mismatch/
  )
  check('Duplicate run', (b) => b.runs.push(b.runs[0]), /Duplicate report/)
  check('Test count', (b) => b.summary.checks++, /summary differs/)
  check(
    'Missing fixture',
    (b) => {
      delete b.proof.fixtures[firstKey(b.proof.fixtures)]
    },
    /changing the fixture set/
  )
  check(
    'Changed fixture',
    (b) => {
      b.proof.fixtures[firstKey(b.proof.fixtures)] = '0'.repeat(64)
    },
    /Fixture changed/
  )
  check(
    'Changed project',
    (b) => {
      b.proof.samples[firstKey(b.proof.samples)] = 'e'.repeat(64)
    },
    /Unexpected public project/
  )
  check(
    'Lost inventory refusal',
    (b) => {
      input(b, 'sourcecrisp').refused = false
    },
    /unexpectedly allows/
  )
  check(
    'Less coverage on replay',
    (b) => input(b, 'sourcegitbook').unchanged--,
    /replay incomplete/
  )
  check(
    'Changed fixture folder digest',
    (b) => {
      b.proof.fixtureDigests.readme = '0'.repeat(64)
    },
    /Fixture folders differ/
  )
  check('Lost ReadMe index', (b) => input(b, 'readmetree').verified--, /Missing ReadMe category/)
  check('Missing ReadMe link', (b) => input(b, 'readmetree').links--, /Missing ReadMe category/)
  check(
    'Extra surrounding file',
    (b) => input(b, 'sourcefern').nested.excluded--,
    /Nested project replay differs/
  )
  check(
    'Wrong MkDocs exclusions',
    (b) => input(b, 'mkdocsproject').excluded--,
    /Incorrect project scope/
  )
  check(
    'Missing MkDocs build',
    (b) => {
      b.proof.expanded.projects.mkdocs.strictBuild = false
    },
    /Missing project validation/
  )
  check(
    'GitBook accepted changed record',
    (b) => {
      input(b, 'gitbookproject').changedPathRefused = false
    },
    /Incorrect project scope/
  )
  check(
    'Duplicate article identity',
    (b) => b.proof.expanded.articleIds--,
    /Wrong article identity count/
  )
  check('Skipped test', (b) => b.runs[0].skipped.push('profiles'), /AssertionError/)
  check(
    'Failed check',
    (b) => {
      b.runs[0].scenarios[0].checks[0].ok = false
    },
    /AssertionError/
  )
  check(
    'Replaced public page',
    (b) => {
      input(b, 'siteexampleinstall').sha256 = '0'.repeat(64)
    },
    /Wrong rendered sample/
  )
  check(
    'Changed guide name',
    (b) => {
      input(b, 'catalog').guides[0] = 'unknown'
    },
    /Guide list differs/
  )
  check(
    'Public selection',
    (b) => input(b, 'publicgitbook').verified--,
    /Public selection verification differs/
  )
  check(
    'Refusal changed to draft',
    (b) => {
      input(b, 'siteexampleinstall').status = 'draft'
    },
    /Wrong website outcome/
  )
  check('Lost compiled link', (b) => input(b, 'compiledtiny').stats.links--, /Compiled/)
  check(
    'Lost conversion review',
    (b) => {
      input(b, 'compiledformatted').previewExit = 0
    },
    /Wrong preview review/
  )
  check(
    'Lost alternate reader',
    (b) => input(b, 'compiledtiny').readers.pop(),
    /Different conversion readers/
  )
  check(
    'Lost client coverage',
    (b) => suite(b, 'sourcecsv', 'win32').scenarios[1].checks.pop(),
    /Different checks/
  )
  check(
    'Reader type',
    (b) => {
      input(b, 'sourcecsv').kind = 'drafts'
    },
    /Wrong reader kind/
  )
  check(
    'Guest identity',
    (b) => {
      input(b, 'legacy').legacyRuntime.arch = 'other'
    },
    /Legacy runtime did not match/
  )
  if (suite(bundle, 'livemintstatus'))
    check(
      'Live replay',
      (b) => {
        input(b, 'livemintstatus').replayed = false
      },
      /Missing live site replay/
    )
  check(
    'Missing upgrade',
    (b) => b.runs.find((r) => r.upgrades).upgrades.pop(),
    /Missing workspace upgrade/
  )
  check(
    'Lost restart',
    (b) => {
      b.runs.find((r) => r.upgrades).upgrades[0].starts = 1
    },
    /Missing second migration/
  )
  check(
    'Lost ARM scale run',
    (b) => b.runs.splice(b.runs.indexOf(suite(b, 'scale', 'linux', 'arm64')), 1),
    /Missing scale on linux-arm64/
  )
  check(
    'Input count differs for one client',
    (b) => {
      const batches = suite(b, 'scale', 'win32').scenarios[0].measurements.batches
      batches[0].inputRows++
      batches[1].inputRows--
    },
    /Different scale results across clients/
  )
  // Change only the reported selection. The rollback and handoff checks
  // independently depend on the first post and draft input digests.
  check('Selection order', (b) => scale(b).batches.reverse(), /CLI batches differ/)
  check(
    'Mislabeled importer',
    (b) => {
      scale(b).batches[0].type = 'other'
    },
    /Mismatched batch reader/
  )
  check('Lost posts', (b) => scale(b).feedback.rows--, /Incomplete stored post audit/)
  check('Wrong vote count', (b) => scale(b).feedback.votes--, /Wrong historical vote total/)
  check(
    'Merged profiles',
    (b) => scale(b).feedback.historicalProfiles--,
    /Wrong number of historical profiles/
  )
  check(
    'Missing target reads',
    (b) => scale(b).receiptTargets.pop(),
    /Missing receipt target checks/
  )
  check(
    'Changed archive type',
    (b) => {
      scale(b).batches[0].zip = true
    },
    /Wrong folder or ZIP/
  )
  check(
    'Duplicated batch',
    (b) => {
      scale(b).batches[1].offset = 0
    },
    /Wrong batch offset/
  )
  check('Lost draft target', (b) => scale(b).documents.links--, /AssertionError/)
  check(
    'Duplicated sort',
    (b) => {
      scale(b).sweeps[0].label = 'oldest'
    },
    /Incomplete sort or filter coverage/
  )
  check('Lost record in a sweep', (b) => scale(b).sweeps[0].rows--, /AssertionError/)
  check(
    'Restore allowed',
    (b) => {
      input(b, 'archives').refused = false
    },
    /Incomplete native archive check/
  )
  check(
    'Missing workbook control',
    (b) => b.spreadsheets.inferredIdsChanged--,
    /Missing spreadsheet control/
  )
  check(
    'Renamed CSV headers omitted',
    (b) => input(b, 'sourcesheetfeaturebase').cells--,
    /Missing spreadsheet cells/
  )
  check(
    'Spreadsheet replay duplicated rows',
    (b) => input(b, 'sourcesheetuservoice').exports.ods.unchanged--,
    /Spreadsheet replay changed IDs/
  )
  check(
    'Spreadsheet bytes reused',
    (b) => {
      const s = input(b, 'sourcesheetintermediate')
      s.exports.xlsx.sha256 = s.sourceSha256
    },
    /Expected a distinct spreadsheet export/
  )
  check(
    'Unchecked workbook content',
    (b) => {
      b.spreadsheets.exports.xlsx.canny = '0'.repeat(64)
    },
    /Unverified spreadsheet output/
  )
  check(
    'Automatic retry of a failed write',
    (b) => input(b, 'rollbackposts').attempts++,
    /Incomplete final receipt recovery/
  )
  check(
    'Draft survived rollback',
    (b) => input(b, 'rollbackdrafts').rolledBack--,
    /Incomplete final receipt recovery/
  )
  check(
    'Duplicate receipts',
    (b) => input(b, 'rollbackdrafts').runs++,
    /Incomplete final receipt recovery/
  )
  check(
    'Missing profiles after retry',
    (b) => input(b, 'rollbackposts').stored.historicalProfiles--,
    /Incomplete final receipt recovery/
  )
  check('Missing visibility check', (b) => input(b, 'limits').restricted--, /visibility/)
  check(
    'Archived issue accepted',
    (b) => (input(b, 'sourcelinear').stopped = null),
    /Incomplete issue transfer/
  )
  check(
    'Issue template changed',
    (b) => (input(b, 'sourcegithub').templateSha256 = 'a'.repeat(64)),
    /Incomplete issue transfer/
  )
  check(
    'Different jq filter',
    (b) => (b.trackerProof.files['github.jq'] = 'b'.repeat(64)),
    /Different issue samples/
  )
  check(
    'Missing Linear reference',
    (b) => (b.trackerProof.linear.headerMatches = 0),
    /Missing Linear header/
  )
  check('Missing GitHub page', (b) => b.trackerProof.github.queries--, /Incomplete GitHub CLI/)
  check('Inflated web total', (b) => b.web.passed++, /Inconsistent focused web total/)
  check('Missing application shard', (b) => b.web.shards.shift(), /Missing web shard/)
  check(
    'Hidden web failure',
    (b) => {
      const failing = b.web.shards.find((s) => s.failed > 0)
      if (failing) failing.failures.pop()
      else b.web.shards[0].failures.push({ failed: 1 })
    },
    /Inconsistent web failures/
  )
  check('Fewer distinct targets', (b) => b.handoff.distinct--, /Incomplete plan handoff/)
  check(
    'Missing concurrent request',
    (b) => b.handoff.transfers[1].queued--,
    /Unexpected plan handoff/
  )
  check('Missing stale refusal', (b) => b.handoff.transfers[3].stale--, /Unexpected plan handoff/)
  check(
    'Receipt reused by other key',
    (b) => b.handoff.transfers[0].refused.pop(),
    /Unexpected plan handoff/
  )
  check(
    'Skipped client handoff',
    (b) => (b.handoff.transfers[4].appliedBy = 1),
    /Unexpected plan handoff/
  )
  check('Missing WebKit', (b) => b.browser.pop(), /Missing browser run/)
  if (bundle.summary.version !== '0.1.0-preview.8') {
    check(
      'Replaced first-click CSV case',
      (b) => {
        for (const browser of b.browser) {
          const i = browser.checks.findIndex((title) =>
            title.includes('before the app scripts load')
          )
          browser.checks[i] = 'A different import case'
        }
      },
      /Missing first-click CSV download/
    )
  }
  check(
    'Wrong CLI used from browser',
    (b) => (b.browser[0].sha256 = '0'.repeat(64)),
    /Browser run used another CLI/
  )
  check('Missing CLI project', (b) => b.browser[0].cli.pop(), /Incomplete browser matrix/)
  check('Flaky UI', (b) => b.browser[1].flaky++, /Incomplete browser matrix/)
  check(
    'Same browser case twice',
    (b) => (b.browser[1].cli[2] = b.browser[1].cli[0]),
    /Repeated browser case/
  )
  check('Incomplete pagination', (b) => input(b, 'throttle').resumed--, /Incomplete pagination/)
  check('Fewer website drafts', (b) => input(b, 'sitewebsite').verified--, /Missing website drafts/)
  check(
    'Wrong CI package',
    (b) => {
      b.ci.sha256 = '0'.repeat(64)
    },
    /Wrong CI package/
  )
  check(
    'Fewer installed commands',
    (b) => b.commandExamples.results.pop(),
    /Incomplete command examples/
  )
  check(
    'No terminal apply',
    (b) => {
      b.commandExamples.results.find((r) => r.name === 'import apply').terminal = false
    },
    /Missing interactive example/
  )
  if (bundle.summary.version !== '0.1.0-preview.8') {
    check(
      'Missing API catalog check',
      (b) => {
        const { commands } = suite(b, 'discovery')
        commands['--help'].calls += commands['api list'].calls
        delete commands['api list']
      },
      /Missing command coverage/
    )
    check(
      'Repeated API catalog check',
      (b) => {
        const { commands } = b.runs.find((run) => run.upgrades)
        commands['--help'].calls--
        commands['api list'].calls++
      },
      /Expected one API catalog check/
    )
  }
  check(
    'Inconsistent command count',
    (b) => suite(b, 'discovery').commands['posts list'].calls++,
    /Command call counts differ/
  )
  check(
    'Inconsistent timing',
    (b) => {
      suite(b, 'discovery').commands['auth list'].p95Ms = -1
    },
    /Invalid command timings/
  )
  check('Missing CI check', (b) => b.ci.checks.pop(), /Missing CI checks/)
  check(
    'Rebuild mismatch',
    (b) => {
      b.runtimeInfo.rebuildSha256 = ''
    },
    /Rebuild mismatch/
  )
  check(
    'Broken guide',
    (b) => {
      b.referenceChecks[0].status = 404
    },
    /Unreachable guide/
  )
  check('Missing guide link', (b) => b.referenceChecks.pop(), /Guide URLs differ/)
  check('Missing Node tests', (b) => b.unit.pop(), /Missing Node tests/)
  check('Fewer installed tests', (b) => b.unit[0].passed--, /Incomplete installed-package tests/)
  if (bundle.summary.version !== '0.1.0-preview.8') {
    check('Other test archive', (b) => (b.unit[0].sha256 = '00'), /Unit tests used another CLI/)
    check('Skipped package test', (b) => b.unit[0].skipped++, /Incomplete installed-package tests/)
  }
  check('Missing npm install', (b) => b.firstRun.pop(), /Missing npm install/)
  check(
    'Lost map check',
    (b) => {
      b.firstRun[0].checkedMap = false
    },
    /Incomplete first run/
  )
  check('Missing guest install', (b) => b.guestInstalls.pop(), /Missing guest install/)
  check(
    'Missing shell check',
    (b) => {
      b.guestInstalls[0].verifiedPipeline = false
    },
    /Incomplete guest install/
  )
  check(
    'Vendor input changed',
    (b) => {
      b.vendorDocs.projects[1].sha256 = '0'.repeat(64)
    },
    /Vendor inputs differ/
  )
  check('Missing vendor test', (b) => b.vendorDocs.controls.pop(), /Missing vendor controls/)
  check('Offline client missing', (b) => b.offline.pop(), /Expected all offline clients/)
  check(
    'Offline comparison failed',
    (b) => {
      b.offline[0].results[0].ok = false
    },
    /Failed CLI comparison/
  )
  check(
    'CLI results repeated',
    (b) => {
      b.offline[0].results[1] = b.offline[0].results[0]
    },
    /Repeated CLI comparison/
  )
  check('Input format missing', (b) => b.formats[0].items.pop(), /Missing file formats/)
  check('Wrong row total', (b) => b.formats[0].items[0].records--, /Wrong format counts/)
  check(
    'Different input bytes',
    (b) => {
      b.formats[1].items[0].inputSha256 = '0'.repeat(64)
    },
    /Cross-client file results differ/
  )
  console.log('Original evidence passed and', rejected, 'altered copies were rejected.')
} finally {
  rmSync(temporary, { recursive: true, force: true })
}
