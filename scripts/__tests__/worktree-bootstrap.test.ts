// @vitest-environment node
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const example =
  'DATABASE_URL=postgresql://example@localhost:5432/quackback\n' +
  'TEST_DATABASE_URL=postgresql://example@localhost:5432/quackback_test\n'

// Run a copy with a fake Git checkout and no services. Record the names the
// shell would pass to the migration command. Never use the developer's .env.
function bootstrap(opts: { main?: string; existing?: string; name?: string }) {
  const root = mkdtempSync(join(tmpdir(), 'qb-bootstrap-'))
  try {
    const work = join(root, opts.name ?? 'qa-branch')
    const bin = join(root, 'bin')
    mkdirSync(bin)
    mkdirSync(join(work, 'scripts'), { recursive: true })
    mkdirSync(join(work, 'apps/web/src'), { recursive: true })
    writeFileSync(join(work, 'apps/web/src/routeTree.gen.ts'), '')
    writeFileSync(join(work, '.env.example'), example)
    if (opts.main) writeFileSync(join(root, '.env'), opts.main)
    if (opts.existing) writeFileSync(join(work, '.env'), opts.existing)
    const script = join(work, 'scripts/worktree-bootstrap.sh')
    copyFileSync(new URL('../worktree-bootstrap.sh', import.meta.url), script)
    const stub = (name: string, body: string) =>
      writeFileSync(join(bin, name), '#!/bin/sh\n' + body + '\n', { mode: 0o700 })
    stub('git', 'if [ "$1" = rev-parse ]; then echo "$MAIN/.git"; fi')
    stub('lsof', 'exit 1')
    stub('docker', 'echo 1')
    stub('bun', 'case "$*" in *db:migrate) echo "${DATABASE_URL##*/}" >>targets ;; esac')

    execFileSync('/bin/bash', [script], {
      cwd: work,
      env: { MAIN: root, PATH: bin + ':/usr/bin:/bin' },
      timeout: 5000,
    })
    return {
      targets: readFileSync(join(work, 'targets'), 'utf8').trim().split('\n'),
      env: readFileSync(join(work, '.env'), 'utf8'),
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

describe('linked worktree migration targets', () => {
  const expected = ['quackback_qa_branch', 'quackback_test_qa_branch']

  it('uses fresh databases when the main checkout only has an example', () => {
    expect(bootstrap({}).targets).toEqual(expected)
  })

  it('never reuses the custom database names it just copied from the main checkout', () => {
    const main =
      'DATABASE_URL=postgres://example@localhost/primary_dev\n' +
      'TEST_DATABASE_URL=postgres://example@localhost/primary_test\n'
    expect(bootstrap({ main }).targets).toEqual(expected)
  })

  it.each(['127.0.0.1:5432', 'localhost', '[::1]:5432', 'LOCALHOST', ''])(
    'recognises the shared local test database on %s with other credentials and options',
    (host) => {
      const existing = `export TEST_DATABASE_URL="postgres://example@${host}/quackback_test?sslmode=disable" # shared\n`
      expect(bootstrap({ existing }).targets).toEqual(expected)
    }
  )

  it('recognises a copy made before bootstrap with the main checkout’s custom names', () => {
    const main =
      'DATABASE_URL=postgres://example@localhost/primary_dev\n' +
      'TEST_DATABASE_URL=postgres://example@localhost/primary_test\n'
    expect(bootstrap({ main, existing: main }).targets).toEqual(expected)
  })

  it('recognises a copied target even after an older bootstrap rewrote the URL', () => {
    const main =
      'DATABASE_URL=postgres://example@localhost/primary_dev\n' +
      'TEST_DATABASE_URL=postgres://example@localhost/primary_test\n'
    const existing =
      'DATABASE_URL=postgresql://other@localhost:5432/primary_dev\n' +
      'TEST_DATABASE_URL=postgresql://other@127.0.0.1:5432/primary_test?sslmode=disable\n'
    expect(bootstrap({ main, existing }).targets).toEqual(expected)
  })

  it('stops before migrations if a generated name would select a main database', () => {
    const main = 'TEST_DATABASE_URL=postgres://example@localhost/quackback_test_qa_branch\n'
    expect(() => bootstrap({ main })).toThrow('Database name collision')
  })

  it('does not use the shared test database as a development database for a branch named test', () => {
    const { targets } = bootstrap({ name: 'test' })
    expect(targets).not.toContain('quackback_test')
    expect(new Set(targets).size).toBe(2)
  })

  it('keeps a distinct suffix for worktrees with no ASCII letters or digits', () => {
    const { targets } = bootstrap({ name: '修理' })
    expect(targets[1]).toMatch(/^quackback_test_.+/)
  })

  it('preserves explicitly configured databases including a different local port on rerun', () => {
    const existing =
      'DATABASE_URL=postgresql://example@localhost:5432/custom_dev\n' +
      'TEST_DATABASE_URL=postgresql://example@localhost:5544/quackback_test\n'
    const result = bootstrap({ existing })
    expect(result.env).toContain(
      'TEST_DATABASE_URL=postgresql://example@localhost:5544/quackback_test'
    )
    expect(result.targets).toEqual(['custom_dev', 'quackback_test'])
  })
})
