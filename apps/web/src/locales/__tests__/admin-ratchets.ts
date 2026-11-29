/**
 * The admin ratchets: each scan, its baseline beside the tests, and what to do
 * about a finding. The tests and `bun run i18n:baseline` both read this list.
 */
import { join } from 'node:path'
import { adminSourceFiles, directionSourceFiles, type Scan } from './admin-ratchet'
import { scanDirection } from './admin-direction-scan'
import { scanEnglish } from './admin-english-scan'

export interface Ratchet {
  name: string
  scan: Scan
  /** The files it reads, relative to `apps/web/src`. */
  files: () => string[]
  baselinePath: string
  /** What a finding is, for the failure message ("English strings in code"). */
  problem: string
  /** How to fix one. */
  fix: string
}

export const RATCHETS: Ratchet[] = [
  {
    name: 'english',
    scan: scanEnglish,
    files: adminSourceFiles,
    baselinePath: join(import.meta.dirname, 'admin-english-baseline.json'),
    problem: 'English strings in code',
    fix: 'Move these strings to the catalog (en.json and the 12 other languages).',
  },
  {
    name: 'direction',
    scan: scanDirection,
    files: directionSourceFiles,
    baselinePath: join(import.meta.dirname, 'admin-direction-baseline.json'),
    problem: 'left/right classes, unmirrored icons or one-way moves',
    fix: 'Use the start/end class shown, add rtl:-scale-x-100 to icons that point back or next, and give a quarter turn or a sideways move its rtl: opposite. Keep left/right only where the side is physical.',
  },
]
