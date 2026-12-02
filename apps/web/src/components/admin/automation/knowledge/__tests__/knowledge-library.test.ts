import { describe, expect, it } from 'vitest'
import {
  availabilityChip,
  fileMimeType,
  groupWebSources,
  heldAiPermissions,
  lockedSides,
  normalizeWebsiteAddress,
  pathPrefixesToGlobs,
  precheckFile,
  uploadRefusal,
} from '../knowledge-library'
import { matchesPathFilters } from '@/lib/server/domains/assistant/web-source.service'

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

  it('reads the server refusals, and offers Retry only for a passing problem', () => {
    expect(uploadRefusal('Upload a PDF or Word document.')).toEqual({
      problem: 'unsupported_type',
      retryable: false,
    })
    expect(uploadRefusal('The file does not look like a PDF or Word document.')).toEqual({
      problem: 'unsupported_type',
      retryable: false,
    })
    expect(uploadRefusal('The file is too large. The limit is 50 MB.')).toEqual({
      problem: 'too_large',
      retryable: false,
    })
    expect(uploadRefusal('The file is empty.')).toEqual({ problem: 'empty', retryable: false })
    expect(uploadRefusal('Document not found.')).toEqual({
      problem: 'document_gone',
      retryable: false,
    })
    expect(uploadRefusal('Access denied')).toEqual({ problem: 'access_denied', retryable: false })
    for (const passing of [
      'This upload has expired. Upload the file again.',
      "The file didn't finish uploading.",
      'Upload failed.',
      null,
    ]) {
      expect(uploadRefusal(passing)).toEqual({ problem: 'upload_incomplete', retryable: true })
    }
  })

  it('falls back to the extension when the browser gives no type', () => {
    expect(fileMimeType({ name: 'Guide.DOCX', type: '' })).toBe(DOCX)
    expect(fileMimeType({ name: 'notes.doc', type: '' })).toBeNull()
    expect(fileMimeType({ name: 'x.pdf', type: 'text/plain' })).toBeNull()
  })
})

describe('groupWebSources', () => {
  const page = (id: string, url: string, fetchedAt: string, agent = true, copilot = true) => ({
    id,
    url,
    title: id,
    availableToAgent: agent,
    availableToCopilot: copilot,
    fetchedAt: new Date(fetchedAt),
  })

  it('groups pages by host, labels a one-page site with its path, newest first', () => {
    const groups = groupWebSources([
      page('a', 'https://docs.acme.com/', '2026-11-01'),
      page('b', 'https://docs.acme.com/start', '2026-11-03', false, true),
      page('c', 'https://acme.com/legal/', '2026-11-05'),
    ])
    expect(groups.map((g) => [g.label, g.pageCount, g.pageIds])).toEqual([
      ['acme.com/legal', 1, ['c']],
      ['docs.acme.com', 2, ['a', 'b']],
    ])
    expect(groups[1].lastSyncedAt.toISOString()).toBe(new Date('2026-11-03').toISOString())
    // Any page on the Agent puts the website on the Agent.
    expect(groups[1].availability).toEqual({ agent: true, copilot: true })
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
