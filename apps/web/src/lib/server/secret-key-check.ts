/**
 * Start-up check: can the configured `SECRET_KEY` open what this database holds?
 *
 * Every stored secret and every session is sealed under `SECRET_KEY`. A key
 * that differs from the one the data was written with breaks each of them
 * separately and quietly: sign-in fails in one place, an integration in
 * another, and no line anywhere names the cause. This check tries the key
 * against a sample of stored ciphertext once at start-up and, when the key does
 * not open it, logs one error that names `SECRET_KEY`.
 *
 * It only reports. It never stops the process, never writes, and reads at most
 * two rows. An install with nothing sealed yet has nothing to check and logs
 * nothing.
 *
 * Single-workspace installs only. A process serving many workspaces makes the
 * same comparison per workspace when it opens that workspace's database.
 */
import { db, sql } from '@/lib/server/db'
import { logger } from '@/lib/server/logger'
import { getExecuteRows } from '@/lib/server/utils/execute-rows'
import { config } from './config'
import { SINGLE_WORKSPACE_NAMESPACE } from './workspaces/workspace-keyed'
import {
  probeHkdfCiphertext,
  probeStoredCiphertext,
  type StoredCiphertextProbe,
} from './workspaces/stored-ciphertext'

const log = logger.child({ component: 'secret-key-check' })

/** Raw stored values to try the key against. Null means the source holds nothing. */
export interface StoredCiphertextSamples {
  /** The oldest `jwks.private_key`: the auth signing key, sealed with the key itself. */
  signingKey: string | null
  /** The oldest `integration_platform_credentials.secrets`: sealed with a derived key. */
  platformCredentials: string | null
}

export type SecretKeyCheckOutcome =
  /** At least one sample opened and none failed. */
  | 'opened'
  /** A sample exists that the key does not open. */
  | 'unopenable'
  /** Nothing is sealed in the sampled places. */
  | 'nothing_stored'
  /** The samples could not be read, so the key was not tried. */
  | 'not_checked'

/** Postgres "undefined table": the database has not been migrated that far. */
const UNDEFINED_TABLE = '42P01'

async function readOldest(query: ReturnType<typeof sql>): Promise<string | null> {
  try {
    const rows = getExecuteRows<{ sample: string | null }>(await db.execute(query))
    return rows[0]?.sample ?? null
  } catch (err) {
    const code =
      (err as { code?: string } | null)?.code ??
      (err as { cause?: { code?: string } } | null)?.cause?.code
    if (code === UNDEFINED_TABLE) return null
    throw err
  }
}

/**
 * The oldest row of each source, not the newest. A process running with a
 * changed key writes new rows it can open, and only the rows written before the
 * change show that the key differs.
 */
export async function readStoredCiphertextSamples(): Promise<StoredCiphertextSamples> {
  const signingKey = await readOldest(sql`
    SELECT private_key AS sample
      FROM jwks
     ORDER BY created_at ASC, id ASC
     LIMIT 1
  `)
  const platformCredentials = await readOldest(sql`
    SELECT secrets AS sample
      FROM integration_platform_credentials
     WHERE secrets <> ''
     ORDER BY created_at ASC, id ASC
     LIMIT 1
  `)
  return { signingKey, platformCredentials }
}

/** Try `secretKey` against each sample. Pure apart from the decrypt attempts. */
export async function probeSecretKey(
  secretKey: string,
  samples: StoredCiphertextSamples
): Promise<StoredCiphertextProbe[]> {
  return [
    await probeStoredCiphertext(secretKey, samples.signingKey),
    probeHkdfCiphertext(secretKey, SINGLE_WORKSPACE_NAMESPACE, samples.platformCredentials),
  ]
}

/**
 * Run the check and log the result. Never throws: a database that cannot be
 * read is a different problem with its own messages, and is not blamed on the key.
 */
export async function checkSecretKeyAgainstStoredData(
  readSamples: () => Promise<StoredCiphertextSamples> = readStoredCiphertextSamples,
  secretKey: string = config.secretKey
): Promise<SecretKeyCheckOutcome> {
  let probes: StoredCiphertextProbe[]
  try {
    probes = await probeSecretKey(secretKey, await readSamples())
  } catch (err) {
    log.debug({ err }, 'SECRET_KEY start-up check skipped: stored samples could not be read')
    return 'not_checked'
  }

  const unopenable = probes.filter((probe) => probe.kind === 'unopenable')
  if (unopenable.length > 0) {
    log.error(
      { sources: unopenable.map((probe) => ('source' in probe ? probe.source : '')) },
      'SECRET_KEY does not open data this database already holds. The most likely cause is ' +
        'that SECRET_KEY has changed since the data was written, or that the database was ' +
        'restored from an install with a different SECRET_KEY. Sign-in tokens, integration ' +
        'tokens, webhook and connector secrets and other stored secrets stay unreadable until ' +
        'SECRET_KEY is set back to the original value. The server keeps running. ' +
        'See docs/configuration.md, "SECRET_KEY is permanent".'
    )
    return 'unopenable'
  }

  if (probes.some((probe) => probe.kind === 'opened')) {
    log.debug('SECRET_KEY opens the stored data sampled at start-up')
    return 'opened'
  }
  return 'nothing_stored'
}
