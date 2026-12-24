// A case gets its own seed so a failing case is replayable without a warm-up.
export function random(seed) {
  let state = seed >>> 0
  const int = (limit) => {
    state = (state + 0x6d2b79f5) >>> 0
    let v = Math.imul(state ^ (state >>> 15), 1 | state)
    v = (v + Math.imul(v ^ (v >>> 7), 61 | v)) ^ v
    return Math.floor((((v ^ (v >>> 14)) >>> 0) / 4294967296) * limit)
  }
  const pick = (items) => items[int(items.length)]
  const shuffle = (source) => {
    const items = [...source]
    for (let i = items.length - 1; i > 0; i--) {
      const j = int(i + 1)
      ;[items[i], items[j]] = [items[j], items[i]]
    }
    return items
  }
  return { int, pick, shuffle }
}

const phrases = [
  'Équipe',
  'cafe\u0301',
  '👩🏽‍💻',
  '右から',
  '🦆',
  'عربي',
  'दोस्त',
  'Zürich',
  'e-mail',
  '100%',
  'Αθήνα',
  '서울',
  '🇨🇦',
  '0.00',
  'R&D',
  'O’Neill',
]
export function label(r) {
  return r.pick(phrases) + ' ' + r.pick(phrases)
}
export function rows(seed, count) {
  const r = random(seed)
  return Array.from({ length: count }, (_, i) => ({
    source_id: String(seed).padStart(10, '0') + ':' + String(i).padStart(4, '0'),
    title: 'Feature ' + seed + '-' + i + ' ' + label(r),
    content: [
      'Detail',
      label(r),
      'a, b',
      'one; two',
      'ab|cd',
      'a "quote"',
      '℉',
      'value\t5',
      'row 1\nrow 2',
      'done',
    ].join(r.pick([' ', '  ', '\n', ', '])),
    author_name: 'Writer ' + i + ' ' + label(r),
    author_email: 'synthetic-' + seed + '-' + i + '@example.test',
    status: r.pick(['open', 'planned']),
    vote_count: r.pick([0, 1, 2, 10, 1000, r.int(10000)]),
    created_at: r.pick([
      '2024-02-29',
      '2024-12-31T23:59:59.999Z',
      '2024-03-31T01:03:00+01:00',
      '2025-04-01T05:32:00-07:00',
      '2025-10-26T02:00:00.000+05:30',
    ]),
  }))
}
export const formats = ['csv', 'tsv', 'semicolon', 'pipe', 'json', 'jsonl', 'ndjson']
export function table(seed, type, records) {
  const r = random(seed ^ 1357)
  const delim = { csv: ',', tsv: '\t', semicolon: ';', pipe: '|' }[type]
  const headers = r.shuffle(Object.keys(records[0]))
  const allQuoted = r.int(2)
  const nl = r.pick(delim ? ['\r\n', '\r', '\n'] : ['\r\n', '\n'])
  function cell(value) {
    const s = String(value)
    return allQuoted || s.includes(delim) || /[\r\n"]/.test(s)
      ? '"' + s.replaceAll('"', '""') + '"'
      : s
  }
  const sorted = records.map((row) => Object.fromEntries(headers.map((k) => [k, row[k]])))
  const lines = delim
    ? [headers, ...sorted.map((row) => Object.values(row))].map((row) => row.map(cell).join(delim))
    : type === 'json'
      ? [JSON.stringify(sorted, null, r.int(2) * 2)]
      : sorted.map((row) => JSON.stringify(row))
  return {
    text: (r.int(2) ? '\ufeff' : '') + lines.join(nl) + (r.int(2) ? nl : ''),
    filename: 'posts.' + (delim && type !== 'tsv' ? 'csv' : type),
    from: delim ? 'csv' : 'json',
  }
}

export function counter(o, key, delta = 1) {
  o[key] = (o[key] ?? 0) + delta
}
export function timing(samples) {
  if (!samples.length) return { count: 0 }
  const ordered = [...samples].sort((a, b) => a - b)
  const pct = (p) => Math.round(100 * ordered[Math.ceil(ordered.length * p) - 1]) / 100
  return {
    count: samples.length,
    minMs: Math.round(ordered[0] * 100) / 100,
    medianMs: pct(0.5),
    p95Ms: pct(0.95),
    maxMs: pct(1),
  }
}
