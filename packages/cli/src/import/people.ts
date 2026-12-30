import { Problem } from '../result'
import { emailOk } from './relationships'
import type { Scan } from './report'
import type { Table } from './tables'
import { basename } from 'node:path'

function group(file: string) {
  const name = basename(file)
    .replace(/\.[^.]+$/, '')
    .toLowerCase()
    .replace(/[- ]+/g, '_')
  if (/^(memberships|company_members|company_users|user_companies)$/.test(name))
    return 'memberships'
  if (/^(companies|accounts|organizations)$/.test(name)) return 'companies'
  if (/^(people|contacts|users|leads)$/.test(name)) return 'people'
  return undefined
}

export function peopleTables(tables: Table[]) {
  return tables.length > 0 && tables.every((t) => group(t.file))
}

export function people(scan: Scan, tables: Table[]) {
  if (!tables.length) throw new Problem('missing_people', 'Choose a people or company table.')
  scan.unit = 'directory records'
  scan.coverage.identity = 'reference check only'
  const people = new Set<string>(),
    companies = new Set<string>(),
    emails = new Set<string>()
  const pairs = new Set<string>()
  const edges: Array<{
    person: string
    company: string
    file: string
    row: number
    line?: number
    item: string
  }> = []
  for (const table of tables) {
    const kind = group(table.file) ?? (tables.length === 1 ? 'people' : null)
    if (!kind)
      throw new Problem(
        'unknown_table',
        'Use people, companies and memberships filenames to distinguish directory tables.'
      )
    scan.count(kind, table.rows.length)
    for (const { cells: c, n, line, malformed } of table.rows) {
      const item = JSON.stringify([table.file, n])
      const loc = { file: table.file, row: n, line }
      scan.item(item)
      if (malformed)
        scan.issue('error', 'malformed_row', 'The directory row is malformed.', loc, item)
      const person = c.user_id || c.person_id || c.contact_id || c.lead_id
      const company = c.company_id || c.account_id || c.organization_id
      if (kind === 'memberships') {
        edges.push({ person: person ?? '', company: company ?? '', ...loc, item })
        continue
      }
      const id = c.id || c.source_id || (kind === 'companies' ? company : person)
      const ids = kind === 'companies' ? companies : people
      if (!id)
        scan.issue(
          'error',
          'missing_identity',
          'Supply a durable source identifier. Names, emails and domains cannot identify records.',
          loc,
          item
        )
      else if (ids.has(id))
        scan.issue(
          'error',
          'duplicate_identity',
          'The source ID is repeated in this directory.',
          loc,
          item
        )
      else ids.add(id)
      if (kind === 'companies') continue
      const email = c.email?.toLowerCase()
      if (email) {
        if (!emailOk(email))
          scan.issue('error', 'invalid_email', 'This contact email is invalid.', loc, item)
        else if (emails.has(email))
          scan.issue(
            'warning',
            'duplicate_email',
            'Source identities sharing this address must remain separate.',
            loc,
            item
          )
        emails.add(email)
      }
      if (company && id) edges.push({ person: id, company, ...loc, item })
      if (c.role || c.email_verified || c.sso_id || c.subscribed)
        scan.count('ignoredAccessFields', 1)
    }
  }
  for (const { person, company, file, row, line, item } of edges) {
    if (!people.has(person) || !companies.has(company)) {
      scan.issue(
        'error',
        'orphan_membership',
        'Check both the person ID and the company ID against the supplied tables.',
        { file, row, line },
        item
      )
      continue
    }
    const key = JSON.stringify([person, company])
    if (pairs.has(key))
      scan.issue(
        'warning',
        'duplicate_membership',
        'A person is listed in this company more than once.',
        { file, row, line },
        item
      )
    pairs.add(key)
  }
  scan.coverage.uniqueMemberships = pairs.size
  scan.coverage.sourceIds = people.size + companies.size
  if (!scan.coverage.sourceIds)
    scan.issue('error', 'empty_directory', 'No valid people or company identifiers were supplied.')
}
