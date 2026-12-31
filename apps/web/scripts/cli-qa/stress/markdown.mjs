// A synthetic rich text corpus. Check each generated span against the editor
// schema on initial parse, then exercise the stored-document export path.
import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { parseArgs } from 'node:util'
import { getSchema } from '@tiptap/core'
import StarterKit from '@tiptap/starter-kit'
import { TableKit } from '@tiptap/extension-table'
import {
  markdownToTiptapJsonWithReview,
  projectContentJsonToMarkdown,
} from '../../../src/lib/server/markdown-tiptap'
import { counter, label, random, timing } from './generate.mjs'
const {
  values: { start, rounds, report },
} = parseArgs({
  options: {
    start: { type: 'string', default: '1' },
    rounds: { type: 'string', default: '1000' },
    report: { type: 'string' },
  },
})
assert.ok(Number.isSafeInteger(+start) && +start > 0 && +start < 1e8)
assert.ok(Number.isSafeInteger(+rounds) && +rounds >= 1 && +rounds <= 50000)
const schema = getSchema([StarterKit, TableKit])
const tick = String.fromCharCode(96)
const fence = tick.repeat(3)
const forms = [
  ['plain', (x) => x, []],
  ['bold', (x) => '**' + x + '**', ['bold']],
  ['italic', (x) => '*' + x + '*', ['italic']],
  ['strike', (x) => '~~' + x + '~~', ['strike']],
  ['inline', (x) => tick + x + tick, ['code']],
  ['struck inline', (x) => '~~' + tick + x + tick + '~~', ['code']],
  ['bold inline', (x) => '**' + tick + x + tick + '**', ['code']],
  ['italic inline', (x) => '*' + tick + x + tick + '*', ['code']],
  ['bold italic', (x) => '***' + x + '***', ['bold', 'italic']],
  ['repeated bold', (x) => '**Choose **' + x + '** now**', ['bold']],
  ['link', (x, url) => '[' + x + '](' + url + ')', ['link']],
  ['link and code', (x, url) => '[Read ' + tick + x + tick + ' now](' + url + ')', ['link']],
  ['italic link', (x, url) => '*[' + x + '](' + url + ')*', ['italic', 'link']],
  ['bold linked code', (x, url) => '**[' + tick + x + tick + '](' + url + ')**', ['bold', 'link']],
  ['struck link', (x, url) => '~~[' + x + '](' + url + ')~~', ['link', 'strike']],
]
const needsReview = new Set([
  'struck inline',
  'bold inline',
  'italic inline',
  'link and code',
  'bold linked code',
])
const stats = {
  schema: 1,
  start: +start,
  rounds: +rounds,
  passed: 0,
  failed: 0,
  parsed: 0,
  exported: 0,
  spans: 0,
  reviewSpans: 0,
  forms: {},
  failedCases: {},
  examples: [],
}
const times = []
function generate(seed) {
  const r = random(seed)
  const expected = []
  const n = 4 + r.int(10)
  const spans = Array.from({ length: n }, (_, i) => {
    const [kind, format, marks] = r.pick(forms)
    counter(stats.forms, kind)
    const token = 'S' + seed + 'x' + i + 'T'
    const url = 'https://example.test/docs/' + seed + '?section=' + i + '#part'
    const text = token + ' ' + label(r)
    expected.push({ kind, token, text, marks, url })
    return format(text, url)
  })
  const language = r.pick(['js', 'css', 'text', 'email-pre', 'email-text', 'plaintext'])
  const code = 'let title = "' + label(r) + '";\n// ' + seed
  const content = [
    '## Entry ' + seed,
    spans.slice(0, -2).join(' / '),
    '| Label | Value |\n| --- | --- |\n| ' + spans.at(-2) + ' | ' + spans.at(-1) + ' |',
    fence + language + '\n' + code + '\n' + fence,
  ]
  return { markdown: content.join('\n\n'), expected, code }
}
function check(doc, fixture) {
  const node = schema.nodeFromJSON(doc)
  node.check()
  let tables = 0
  const code = [],
    spans = []
  node.descendants((n) => {
    if (n.type.name === 'table') tables++
    if (n.type.name === 'codeBlock') {
      assert.ok(!['email-text', 'email-pre'].includes(n.attrs.language), 'reserved language')
      code.push(n.textContent)
    }
    if (n.isText) spans.push(n)
  })
  assert.equal(tables, 1, 'table count')
  assert.deepEqual(code, [fixture.code], 'code block')
  for (const { token, text, marks, url, kind } of fixture.expected) {
    const matching = spans.filter((n) => n.text.includes(token))
    assert.equal(matching.length, 1, kind + ' occurrences')
    const n = matching[0]
    assert.ok(n.text.includes(text), kind + ' label')
    assert.deepEqual(n.marks.map((m) => m.type.name).sort(), marks, kind + ' marks')
    if (marks.includes('link'))
      assert.equal(n.marks.find((m) => m.type.name === 'link').attrs.href, url, kind + ' URL')
  }
  return node.textContent
}
for (let seed = +start; seed < +start + +rounds; seed++) {
  const fixture = generate(seed)
  const began = performance.now()
  let stage = 'parse'
  try {
    const { doc, simplifiedInlineCode } = markdownToTiptapJsonWithReview(fixture.markdown)
    assert.equal(
      simplifiedInlineCode,
      fixture.expected.filter(({ kind }) => needsReview.has(kind)).length,
      'review spans'
    )
    stats.reviewSpans += simplifiedInlineCode
    const content = check(doc, fixture)
    stats.parsed++
    stats.spans += fixture.expected.length
    stage = 'export'
    const exported = projectContentJsonToMarkdown(doc, '')
    assert.ok(exported, 'empty export')
    const { doc: roundtrip, simplifiedInlineCode: repeated } =
      markdownToTiptapJsonWithReview(exported)
    assert.equal(repeated, 0, 'no new simplifications on replay')
    assert.equal(check(roundtrip, fixture), content, 'visible text')
    stats.exported++
    stats.passed++
  } catch (error) {
    const issue =
      stage + ' ' + (error.name === 'AssertionError' ? error.message.split('\n')[0] : 'schema')
    counter(stats.failedCases, issue)
    if (stats.examples.length < 10) stats.examples.push({ seed, issue })
    stats.failed++
  }
  times.push(performance.now() - began)
}
stats.timing = timing(times)
if (report)
  await writeFile(report, JSON.stringify(stats, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
console.log(
  stats.passed,
  'passed,',
  stats.failed,
  'failed,',
  stats.spans,
  'spans,',
  stats.reviewSpans,
  'simplified'
)
if (stats.failed) {
  console.error(Object.entries(stats.failedCases).slice(0, 12))
  process.exitCode = 1
}
