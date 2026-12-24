/**
 * The plain card and stat tile the monitor and incident pages are built from:
 * a bordered section with a title row, and a label over a large value.
 */
import { cn } from '@/lib/shared/utils'

export function StatusTile({
  label,
  value,
  sub,
  alert,
}: {
  label: string
  value: React.ReactNode
  sub?: React.ReactNode
  alert?: boolean
}) {
  return (
    <div className="rounded-lg border border-border/60 bg-card px-3 py-2.5">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="mt-0.5 min-h-6 text-lg font-semibold tabular-nums">{value}</p>
      {sub && (
        <p className={cn('truncate text-xs', alert ? 'text-destructive' : 'text-muted-foreground')}>
          {sub}
        </p>
      )}
    </div>
  )
}

export function StatusCard({
  title,
  aside,
  action,
  flush,
  children,
}: {
  title: string
  aside?: string
  action?: React.ReactNode
  flush?: boolean
  children: React.ReactNode
}) {
  return (
    <section className="rounded-lg border border-border/60 bg-card">
      <header className="flex items-center justify-between gap-3 border-b border-border/50 px-4 py-2.5">
        <h2 className="text-sm font-semibold">{title}</h2>
        {aside && <span className="text-xs text-muted-foreground">{aside}</span>}
        {action}
      </header>
      <div className={flush ? '' : 'p-4'}>{children}</div>
    </section>
  )
}
