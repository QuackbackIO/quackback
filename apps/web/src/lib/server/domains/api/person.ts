import { db, eq, principal, and, ne } from '@/lib/server/db'
import { NotFoundError } from '@/lib/shared/errors'
import { notTestPrincipal } from '@/lib/server/test-data'
import type { PrincipalId } from '@quackback/ids'
import { parseTypeId } from './validation'

export async function person(value: string) {
  const principalId = parseTypeId<PrincipalId>(value, 'principal', 'person ID')
  const row = await db.query.principal.findFirst({
    columns: { id: true },
    where: and(
      eq(principal.id, principalId),
      ne(principal.type, 'service'),
      notTestPrincipal(principal.id)
    ),
  })
  if (!row) throw new NotFoundError('PERSON_NOT_FOUND', 'Person not found')
  return row.id
}
