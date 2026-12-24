import { describe, expect, it } from 'vitest'
import {
  availabilityChip,
  fileMimeType,
  pagePath,
  heldAiPermissions,
  lockedSides,
  normalizeWebsiteAddress,
  pathPrefixesToGlobs,
  precheckFile,
  uploadRefusal,
} from '../knowledge-library'
import { matchesPathFilters } from '@/lib/server/domains/assistant/web-page-fetch'

const PDF = 'application/pdf'
const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
const MB = 1024 * 1024

describe('availabilityChip', () => {
  it('shows nothing in the normal state and names the limit otherwise', () => {
    expect(availabilityChip({ agent: true, copilot: true })).toBeNull()
    expect(availabilityChip({ agent: true, copilot: false })).toBe('agentOnly')
    expect(availabilityChip({ agent: false, copilot: true })).toBe('copilotOnly')
    expect(availabilityChip({ agent: false, copilot: false })).toBe('neither')
  })
})

describe('lockedSides', () => {
  const both = heldAiPermissions(true, true)
  const copilotOnly = heldAiPermissions(false, true)
  const agentOnly = heldAiPermissions(true, false)

  it('locks nothing for a viewer who manages both assistants', () => {
    expect(
      lockedSides(both, { agent: true, copilot: true }, { agent: true, copilot: true })
    ).toEqual({ agent: false, copilot: false })
  })

  it('locks both sides of an item the Agent uses for a Copilot-only manager', () => {
    expect(
      lockedSides(copilotOnly, { agent: true, copilot: true }, { agent: true, copilot: true })
    ).toEqual({ agent: true, copilot: true })
  })

  it('lets a Copilot-only manager switch Copilot on a Copilot-only item, never the Agent on', () => {
    expect(
      lockedSides(copilotOnly, { agent: false, copilot: true }, { agent: false, copilot: true })
    ).toEqual({ agent: true, copilot: false })
  })

  it('on a new item, locks the side the viewer does not manage', () => {
    expect(lockedSides(agentOnly, null, { agent: true, copilot: false })).toEqual({
      agent: false,
      copilot: true,
    })
  })
})

describe('upload pre-checks', () => {
  it('takes PDF and Word files up to 50 MB', () => {
    expect(precheckFile({ name: 'a.pdf', type: PDF, size: 50 * MB })).toEqual({
      ok: true,
      mimeType: PDF,
    })
    expect(precheckFile({ name: 'a.pdf', type: PDF, size: 50 * MB + 1 })).toEqual({
      ok: false,
      reason: 'too_large',
    })
    expect(precheckFile({ name: 'a.png', type: 'image/png', size: 10 })).toEqual({
      ok: false,
      reason: 'unsupported_type',
    })
  })

  it('refuses an empty file', () => {
    expect(precheckFile({ name: 'blank.pdf', type: PDF, size: 0 })).toEqual({
      ok: false,
      reason: 'empty',
    })
  })

  it('reads the server refusal codes, and offers Retry only for a passing problem', () => {
    for (const code of [
      'unsupported_type',
      'too_large',
      'empty',
      'document_gone',
      'access_denied',
    ] as const) {
      expect(uploadRefusal(code)).toEqual({ problem: code, retryable: false })
    }
    // An upload that did not finish, and no code at all (a dropped
    // connection, a server error), are worth a Retry.
    expect(uploadRefusal('upload_incomplete')).toEqual({
      problem: 'upload_incomplete',
      retryable: true,
    })
    expect(uploadRefusal(null)).toEqual({ problem: 'upload_incomplete', retryable: true })
  })

  it('falls back to the extension when the browser gives no type', () => {
    expect(fileMimeType({ name: 'Guide.DOCX', type: '' })).toBe(DOCX)
    expect(fileMimeType({ name: 'notes.doc', type: '' })).toBeNull()
    expect(fileMimeType({ name: 'x.pdf', type: 'text/plain' })).toBeNull()
  })
})

describe('pagePath', () => {
  it('shows the path and query of a failed page, or the address as given', () => {
    expect(pagePath('https://acme.com/legal/terms?v=2')).toBe('/legal/terms?v=2')
    expect(pagePath('https://acme.com')).toBe('/')
    expect(pagePath('not a url')).toBe('not a url')
  })
})

describe('pathPrefixesToGlobs', () => {
  it('turns "starting with" prefixes into the crawl globs the server matches', () => {
    expect(pathPrefixesToGlobs('/docs/')).toEqual(['/docs/*'])
    expect(pathPrefixesToGlobs(' docs, /api/v2 ')).toEqual(['/docs*', '/api/v2*'])
    expect(pathPrefixesToGlobs('')).toEqual([])
    const [glob] = pathPrefixesToGlobs('/docs/')
    expect(matchesPathFilters('/docs/setup', [glob], [])).toBe(true)
    expect(matchesPathFilters('/blog/docs/', [glob], [])).toBe(false)
  })
})

describe('normalizeWebsiteAddress', () => {
  it('adds https:// and refuses what is not a web address', () => {
    expect(normalizeWebsiteAddress('help.acme.com')).toBe('https://help.acme.com/')
    expect(normalizeWebsiteAddress('http://acme.com/docs')).toBe('http://acme.com/docs')
    expect(normalizeWebsiteAddress('ftp://acme.com')).toBeNull()
    expect(normalizeWebsiteAddress('localhost')).toBeNull()
    expect(normalizeWebsiteAddress('  ')).toBeNull()
  })
})
