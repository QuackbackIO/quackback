/**
 * The language detector holds tens of megabytes once loaded, so only the
 * worker's post language jobs may reach it. Requests and the places that
 * write posts queue those jobs and never import the detector, so a web
 * process never loads it.
 */
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { resolveSrcSpecifier, scanTree } from '@/lib/server/policy/dep-graph/scan'

const SRC_ROOT = join(__dirname, '../../../../..') // apps/web/src
const DETECT = 'lib/server/domains/posts/post-language.detect'
const JOBS = 'lib/server/domains/posts/post-language.jobs'
const NAME_JOB = 'lib/server/domains/posts/post-language-name-queue'

const files = scanTree(SRC_ROOT)
const refsTo = (target: string) =>
  files.flatMap((file) =>
    file.imports
      .filter((ref) => resolveSrcSpecifier(file.relPath, ref.specifier) === target)
      .map((ref) => `${file.relPath} ${ref.kind}`)
  )

describe('the language detector stays in the worker', () => {
  it('is imported by the post language jobs only', () => {
    expect(refsTo(DETECT)).toEqual([`${JOBS}.ts static`])
  })

  it('is the only file that names the detector package', () => {
    const named = files.flatMap((file) =>
      file.imports
        .filter((ref) => /^eld(\/|$)/.test(ref.specifier))
        .map((ref) => `${file.relPath} ${ref.kind}`)
    )
    expect(named).toEqual([`${DETECT}.ts dynamic`])
  })

  it('the jobs are loaded only by the job registry, on demand', () => {
    expect(new Set(refsTo(JOBS))).toEqual(
      new Set(['lib/server/jobs/definitions.ts dynamic', `${NAME_JOB}.ts static`])
    )
    expect(refsTo(NAME_JOB)).toEqual(['lib/server/jobs/definitions.ts dynamic'])
  })
})
