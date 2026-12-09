/**
 * Earlier versions of en.json from git, for finding the English a stale
 * translation was made from. Never loaded by the app.
 */
import { execFileSync } from 'node:child_process'
import type { Catalogue } from './catalogue'
import { LOCALES_DIR } from './catalogue'
import { findEnglish } from './sources'

/** How many commits back to look. */
const DEPTH = 300

function git(args: string[]): string {
  return execFileSync('git', args, {
    cwd: LOCALES_DIR,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'ignore'],
  })
}

/** en.json as it was at `rev`, or undefined when git does not have it. */
export function englishAt(rev: string): Catalogue | undefined {
  try {
    return JSON.parse(git(['show', `${rev}:./en.json`])) as Catalogue
  } catch {
    return undefined
  }
}

/**
 * The commit a branch forked from main: the base to compare en.json with
 * when recording or accepting by hand. Undefined when git has no
 * origin/main.
 */
export function forkPoint(): string | undefined {
  try {
    return git(['merge-base', 'HEAD', 'origin/main']).trim() || undefined
  } catch {
    return undefined
  }
}

/**
 * Finds old English by hash in en.json's history, newest commit first,
 * reading each version once. Without git (or past its history) nothing is
 * found, and the caller treats the key as one to draft again.
 */
export function englishFinder(): (key: string, hash: string) => string | undefined {
  let revs: string[] | undefined
  const versions: Catalogue[] = []
  function* history(): Generator<Catalogue> {
    yield* versions
    if (revs === undefined) {
      try {
        revs = git(['log', '--full-history', `-n${DEPTH}`, '--format=%H', '--', 'en.json'])
          .split('\n')
          .filter(Boolean)
      } catch {
        revs = []
      }
    }
    while (revs.length > 0) {
      const version = englishAt(revs.shift()!)
      if (!version) continue
      versions.push(version)
      yield version
    }
  }
  return (key, hash) => findEnglish(key, hash, history())
}
