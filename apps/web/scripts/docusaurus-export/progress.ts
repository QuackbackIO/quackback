/** Only pass fixed stages and numbers here. Source material never belongs on stderr. */
export type ReadProgress =
  { stage: 'robots' | 'sitemap' } | { stage: 'reading'; processed: number; total: number }

type Progress =
  | ReadProgress
  | { stage: 'converting' | 'saving'; count: number }
  | { stage: 'done'; articles: number; skipped: number }

function duration(seconds: number) {
  return seconds < 60 ? seconds + 's' : Math.floor(seconds / 60) + 'm ' + (seconds % 60) + 's'
}

function describe(event: Progress) {
  switch (event.stage) {
    case 'robots':
      return 'Checking robots.txt'
    case 'sitemap':
      return 'Reading sitemap'
    case 'reading':
      return (
        'Reading pages ' +
        event.processed +
        '/' +
        event.total +
        ' (' +
        Math.floor((event.processed * 100) / event.total) +
        '%)'
      )
    case 'converting':
      return 'Converting and checking ' + event.count + ' pages'
    case 'saving':
      return 'Saving ' + event.count + ' articles'
    case 'done':
      return 'Export complete · ' + event.articles + ' articles · ' + event.skipped + ' skipped'
  }
}

/** An interactive status line, or periodic plain lines for explicitly opted-in logs. */
export function startProgress(
  enabled: boolean | undefined,
  stream: Pick<NodeJS.WriteStream, 'isTTY' | 'columns' | 'write'> = process.stderr
) {
  if (!(enabled ?? stream.isTTY)) return
  const interactive = !!stream.isTTY && process.env.TERM !== 'dumb'
  const start = performance.now()
  let current: Progress | undefined
  let last = -1
  let readingSince = start
  function draw(force = false) {
    if (!current) return
    const elapsed = Math.floor((performance.now() - start) / 1000)
    if (!force && elapsed - last < (interactive ? 1 : 15)) return
    last = elapsed
    let line = describe(current) + ' · ' + duration(elapsed) + ' elapsed'
    if (
      current.stage === 'reading' &&
      current.processed >= 5 &&
      current.processed < current.total
    ) {
      const seconds = (performance.now() - readingSince) / 1000
      if (seconds >= 5) {
        const remaining = Math.ceil(
          (seconds * (current.total - current.processed)) / current.processed
        )
        line += ' · ~' + duration(remaining) + ' left to read'
      }
    }
    if (interactive) {
      stream.write('\r\x1b[2K' + line.slice(0, Math.max(1, (stream.columns || 80) - 1)))
    } else {
      stream.write(line + '\n')
    }
  }
  const timer = setInterval(draw, 1000)
  timer.unref()
  return {
    report(event: Progress) {
      const changed = current?.stage !== event.stage
      if (changed && event.stage === 'reading') readingSince = performance.now()
      current = event
      draw(changed || (event.stage === 'reading' && event.processed === event.total))
    },
    stop() {
      clearInterval(timer)
      if (interactive && current) stream.write('\n')
    },
  }
}
