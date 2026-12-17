/**
 * CLI: create an API key through the app's own service, with the options the
 * support API tests need, and print `{ key, id, principalId }`.
 *
 * One options object returns one key. An array returns keys in input order.
 * Usage: bun support-api-key.ts '<json>'
 *   creatorEmail  teammate who creates the key (required)
 *   kind          'personal' (default) | 'workspace'
 *   roleKey       workspace keys: the role the key holds (default 'admin')
 *   scopes        e.g. ['read:chat']; omitted = full access (NULL scopes)
 *   legacy        true: store NULL scopes (a pre-scopes full-access key)
 *   expiresAt     ISO time
 *   name          key name (default "support e2e <kind> key <time>")
 *
 * Workspace keys are granted with the creator's role ceiling taken as admin;
 * the suite only creates them as the admin.
 */
import { db, eq, principal, user, roles, apiKeys } from '@/lib/server/db'
import { createApiKey } from '@/lib/server/domains/api-keys/api-key.service'
import { API_KEY_SCOPES } from '@/lib/shared/api-key-scopes'
import { ALL_PERMISSIONS } from '@/lib/shared/permissions'
import type { RoleId } from '@quackback/ids'

interface Args {
  creatorEmail: string
  kind?: 'personal' | 'workspace'
  roleKey?: string
  scopes?: string[]
  legacy?: boolean
  expiresAt?: string
  name?: string
}

async function createKey(args: Args) {
  const kind = args.kind ?? 'personal'
  const [creator] = await db
    .select({ id: principal.id, role: principal.role })
    .from(principal)
    .innerJoin(user, eq(user.id, principal.userId))
    .where(eq(user.email, args.creatorEmail))
    .limit(1)
  if (!creator) throw new Error(`No principal for ${args.creatorEmail}`)

  let roleId: RoleId | undefined
  if (kind === 'workspace') {
    const [role] = await db
      .select({ id: roles.id })
      .from(roles)
      .where(eq(roles.key, args.roleKey ?? 'admin'))
      .limit(1)
    if (!role) throw new Error(`No role ${args.roleKey}`)
    roleId = role.id as RoleId
  }

  // The service refuses a workspace key without scopes, so a full-access one is
  // created with every scope and then stored the way a pre-scopes key is.
  const fullAccess = args.legacy || (kind === 'workspace' && !args.scopes)
  const scopes = args.scopes ?? (kind === 'workspace' ? API_KEY_SCOPES : undefined)
  const result = await createApiKey(
    {
      name: args.name ?? `support e2e ${kind} key ${Date.now()}`,
      kind,
      ...(roleId ? { roleId } : {}),
      ...(scopes ? { scopes } : {}),
      expiresAt: args.expiresAt ? new Date(args.expiresAt) : null,
    } as Parameters<typeof createApiKey>[0],
    creator.id,
    kind === 'workspace' ? { permissions: ALL_PERMISSIONS, role: 'admin' } : undefined
  )
  if (fullAccess) {
    await db.update(apiKeys).set({ scopes: null }).where(eq(apiKeys.id, result.apiKey.id))
  }
  return {
    key: result.plainTextKey,
    id: result.apiKey.id,
    principalId: result.apiKey.principalId,
  }
}

try {
  const input = JSON.parse(process.argv[2] ?? '{}') as Args | Args[]
  if (Array.isArray(input)) {
    const keys = []
    for (const args of input) keys.push(await createKey(args))
    process.stdout.write(JSON.stringify(keys))
  } else {
    process.stdout.write(JSON.stringify(await createKey(input)))
  }
  process.exit(0)
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err))
  process.exit(1)
}
