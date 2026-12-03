import { describe, expect, it } from 'vitest'
import { badgeStateOf, renderStatusBadge } from '../status.badge'

describe('badgeStateOf', () => {
  it.each([
    ['operational', 'up'],
    ['degraded_performance', 'issues'],
    ['partial_outage', 'issues'],
    ['under_maintenance', 'issues'],
    ['major_outage', 'down'],
    [null, 'unknown'],
  ] as const)('%s reads %s', (status, state) => {
    expect(badgeStateOf(status)).toBe(state)
  })
})

describe('renderStatusBadge', () => {
  it('says the label and state as an image with accessible text', () => {
    const svg = renderStatusBadge({ label: 'status', state: 'up', uptimePct: null })
    expect(svg.startsWith('<svg')).toBe(true)
    expect(svg).toContain('role="img"')
    expect(svg).toContain('aria-label="status: Up"')
    expect(svg).toContain('<title>status: Up</title>')
    expect(svg).toContain('>Up</text>')
  })

  it.each([
    ['up', 'Up'],
    ['issues', 'Issues'],
    ['down', 'Down'],
    ['unknown', 'Unknown'],
  ] as const)('names the %s state %s', (state, word) => {
    expect(renderStatusBadge({ label: 'status', state, uptimePct: null })).toContain(
      `aria-label="status: ${word}"`
    )
  })

  it('adds the uptime when given, with two decimals', () => {
    const svg = renderStatusBadge({ label: 'API', state: 'up', uptimePct: 99.9871 })
    expect(svg).toContain('aria-label="API: Up, 99.99% uptime"')
    expect(svg).toContain('>Up · 99.99%</text>')
  })

  it('escapes the label, so a name cannot break out of the markup', () => {
    const svg = renderStatusBadge({
      label: 'A&B <script>"x"</script>',
      state: 'down',
      uptimePct: null,
    })
    expect(svg).not.toContain('<script>')
    expect(svg).toContain('A&amp;B &lt;script&gt;&quot;x&quot;&lt;/script&gt;')
  })

  it('colours each state differently', () => {
    const fills = (['up', 'issues', 'down', 'unknown'] as const).map(
      (state) =>
        renderStatusBadge({ label: 'status', state, uptimePct: null }).match(
          /data-state-fill="(#[0-9a-f]{6})"/
        )?.[1]
    )
    expect(new Set(fills).size).toBe(4)
  })

  it('grows with the text it holds', () => {
    const width = (svg: string) => Number(svg.match(/^<svg[^>]* width="(\d+)"/)?.[1])
    const short = renderStatusBadge({ label: 'API', state: 'up', uptimePct: null })
    const long = renderStatusBadge({ label: 'Checkout and payments', state: 'up', uptimePct: 99.5 })
    expect(width(long)).toBeGreaterThan(width(short))
  })
})
