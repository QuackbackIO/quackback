/**
 * Names the workspace wrote inside sentences the product words ("Shown as
 * {name}", "{name} is down", "by {name}"): each is a Written value, so it reads
 * in its own direction and the sentence around it keeps the page's. Holds no
 * strings of its own, so the inbox's status links can use it too.
 */
import { Fragment, type ReactNode } from 'react'
import { Written } from '@/components/shared/written'

/** A name (a monitor's, a group's, a person's) as a value in a translated sentence. */
export function writtenName(name: string): ReactNode {
  return <Written>{name}</Written>
}

/** The parts of a line joined with " · ", leaving out the empty ones; null when none is left. */
export function dotLine(parts: ReadonlyArray<ReactNode>): ReactNode {
  const kept = parts.filter((p) => p !== null && p !== undefined && p !== false && p !== '')
  if (kept.length === 0) return null
  return kept.map((part, i) => (
    <Fragment key={i}>
      {i > 0 && ' · '}
      {part}
    </Fragment>
  ))
}

/** A line with its first letter capitalized, when it starts with the product's own words. */
export function capitalized(line: ReactNode): ReactNode {
  const upper = (text: string) => text.charAt(0).toLocaleUpperCase() + text.slice(1)
  if (typeof line === 'string') return upper(line)
  if (Array.isArray(line) && typeof line[0] === 'string') return [upper(line[0]), ...line.slice(1)]
  return line
}
