import type { StatusResponseTimePoint } from './status-response-time'

const WIDTH = 240
const HEIGHT = 32
const PAD = 2

/**
 * Each hour's median response time as a thin line, a gap where an hour has
 * nothing measured. Decorative: the words beside it (`StatusResponseTime`)
 * say what it shows.
 */
export default function StatusResponseChart({ points }: { points: StatusResponseTimePoint[] }) {
  const values = points.map((p) => p.p50Ms).filter((ms): ms is number => ms !== null)
  const max = Math.max(...values, 1)
  const step = points.length > 1 ? WIDTH / (points.length - 1) : WIDTH
  const y = (ms: number) => PAD + (HEIGHT - PAD * 2) * (1 - ms / max)

  // One path per run of measured hours; a lone hour draws as a dot.
  const runs: string[] = []
  const dots: Array<{ x: number; y: number }> = []
  let run: Array<[number, number]> = []
  const close = () => {
    if (run.length === 1) dots.push({ x: run[0][0], y: run[0][1] })
    else if (run.length > 1) runs.push(`M${run.map(([x, v]) => `${x},${v}`).join('L')}`)
    run = []
  }
  points.forEach((p, i) => {
    if (p.p50Ms === null) close()
    else run.push([Math.round(i * step * 10) / 10, Math.round(y(p.p50Ms) * 10) / 10])
  })
  close()

  return (
    <svg
      aria-hidden="true"
      viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
      preserveAspectRatio="none"
      className="h-8 min-w-0 flex-1 text-muted-foreground"
    >
      <line
        x1={0}
        x2={WIDTH}
        y1={HEIGHT - PAD}
        y2={HEIGHT - PAD}
        stroke="currentColor"
        strokeOpacity={0.2}
        vectorEffect="non-scaling-stroke"
      />
      {runs.map((d) => (
        <path
          key={d}
          d={d}
          fill="none"
          stroke="currentColor"
          strokeWidth={1.5}
          strokeLinejoin="round"
          vectorEffect="non-scaling-stroke"
        />
      ))}
      {dots.map((dot) => (
        <circle key={`${dot.x}`} cx={dot.x} cy={dot.y} r={1.5} fill="currentColor" />
      ))}
    </svg>
  )
}
